# ADR-0016：M2 Mission Runtime 第一片——持久任务状态机、评估记录与崩溃恢复

> [English](0016-mission-runtime-first-slice.en.md) | 中文

- 状态：Accepted
- 日期：2026-12-20
- 里程碑：M2 主体（G1–G4 门禁之后的 Mission Runtime）

## 背景

ADR-0010/0013/0014/0015 已关闭 M2 的 G1–G4 门禁；下一步是 Mission Runtime 主体。M2 不要求一次交付完整任务引擎，本 ADR 确定并交付第一片：可恢复的 Mission/Task/Attempt 事件溯源状态机、独立评估记录、租约/围栏、有限重试与 mission 预算信封接线。范围严格限定，未实现的能力列在最后。

## 决定与实现

新增 `src/mission/runtime.js` 的 `MissionRuntime`（`src/index.js` 重新导出）：

1. **真源与单写者**：直接复用 Cairnline 的 `JsonlLog`（JSONL 只追加事件日志）；`new MissionRuntime({file})` 从日志回放重建全部状态。每次变更先校验，再追加事件并应用到内存投影；无独立 SQLite 投影（需要时后续追加）。
2. **Mission 状态机**：`draft → ready(arm) → running(start) → verifying → completed`；旁路 `paused(resume)`、`blocked(resume)`、`cancelled`、`failed` 终态。状态迁移必须携带 `expectedRevision`，不匹配抛 `REVISION_MISMATCH`，未携带抛 `REVISION_REQUIRED`；每次追加事件使 mission revision +1。
3. **Plan/DAG**：`acceptPlan(missionId, {tasks:[{id,goal,deps[],maxAttempts}], planVersion})` 校验非空、id 唯一、依赖存在且无环（`INVALID_PLAN`），版本化追加 `plan.accepted`。任务初始 `pending`；mission running 时，依赖全部 `done` 的 pending 任务追加 `task.ready`。
4. **Task/Attempt 状态机**：
   - Task：`pending → ready → running → submitted → verifying → done | failed`，旁路 `cancelled`。
   - Attempt：`active → submitted → settled | failed`，旁路 `orphaned`（恢复器判定）/`cancelled`。每次 claim 创建新 attempt id，`epoch = attemptCount`，旧 attempt 只读。
   - `claimTask(taskId,{workerId,sessionId,ttlMs})`：要求 mission running、task ready；默认租约 120s（`leaseTtlMs`）。`heartbeat(attemptId,{epoch,extendMs})` 校验 epoch 并延长租约（不缩短）。
   - `submitAttempt(attemptId,{epoch,output,checkpoint,handoff})`：要求 epoch 当前且 attempt active；过期 epoch 抛 `FENCED`。保存 output/checkpoint/handoff 于 attempt。
   - `recordEvaluation(taskId,{attemptId,epoch,evaluatorId,verdict,evidence,reason})`：要求 task submitted、attempt submitted、epoch 当前；`verdict` 为 `pass|fail`。**pass 必须携带至少一条含非空 `hash` 的 evidence**（否则 `EVIDENCE_REQUIRED`，且不写事件、不改状态）。pass → task done、attempt settled；fail → attempt failed，若 `attemptCount < maxAttempts` 则 task 回到 ready（下一次 claim epoch+1），否则 task failed 并追加 mission.failed。所有任务 done 后追加 mission.verifying 再 mission.completed。
5. **取消传播**：`cancelMission(missionId,{expectedRevision,reason})` 对非终态 mission 追加 `attempt.cancelled`（active attempts）与 `mission.cancelled`；应用后所有非终态任务（含 pending）标 cancelled。终态重复取消抛 `INVALID_STATE`。
6. **租约/崩溃恢复**：`recoverOrphans({now, missionId})` 将所有 `active` 且 `leaseExpiresAt <= now` 的 attempt 标 `orphaned`、结束原因 `lease-expired`；对应 task 若还有重试额度回 `ready`，否则 `failed` 并追加 `mission.failed`。恢复后旧 attempt 的 heartbeat/submit 被拒（`ATTEMPT_NOT_ACTIVE` 或 `FENCED`）；重新 claim 得到新 attempt id 与 epoch+1。`new MissionRuntime({file})` 重放后可继续执行或恢复。
7. **Mission 预算接线（可选）**：构造时传入 `budgetCoordinator`（`MissionBudgetCoordinator`）时，`createMission` 同时在账本打开 `mission:<id>:total`；`claimTask` 若带 `sessionId`，调用 `coordinator.bindSession(missionId, sessionId,{role:'execution'})`，使该执行会话及其 aux 上卷到 mission total。未传 coordinator 时 MissionRuntime 完全独立、仅维护任务状态。
8. **查询 API**：`getMission`、`getState`（mission/tasks/attempts/evaluations 深拷贝）、`listTasks`、`listAttempts`、`listEvaluations`、`listMissions`。

## 证据

- `tests/mission.test.js`（6/6）：生命周期 DAG/重试/评估证据/completion；CAS 与非法 plan；取消传播；崩溃恢复 + 旧 worker 围栏 + 新 epoch 完成 + 再次重载；orphan 重试耗尽 fail mission；MissionBudgetCoordinator 集成（mission total + worker session parent）。
- `evals/suites/m2-mission.mjs` → `evals/reports/m2-mission.{json,md}`（4/4）：lifecycle DAG/retry、CAS/evidence、crash recovery/fencing、budget envelope。
- 仓库测试总数 54/54（含原有 48 + mission 6）。

## 明确未实现（后续切片）

- 真正调用 DSH worker/subagent 的 WorkerAdapter、执行节点与评估节点执行器；
- Effect Ledger（工具副作用 intent/commit/补偿）、artifact hash 校验与 checkpoint 引用的完整性验证（当前只保存 checkpoint 对象，不验证 workspace commit/artifact 可达性）；
- 独立评估子账户的自动创建/预算保护与 evaluator 模型调用；
- Handoff 结构化重建上下文、结构化 compaction、任务级租约回收后的自动调度循环（当前 `recoverOrphans` 是显式恢复调用）；
- 合并队列、worktree/容器隔离、Human-in-the-loop 问题、任务级并发/并行 DAG；
- 插件运行时工具接口（当前为库级导出，尚未将 mission 动作暴露为 DSH 工具；`cairnline_mission` 仍只管理预算信封）。

## 后果

- 第一次有了可回放、可 CAS、可围栏、可恢复的 Mission/Task/Attempt 持久状态机，并与 G4 mission 预算信封打通。
- 仍是库级第一片，不是完整任务执行器；后续应优先做 WorkerAdapter 执行节点 + Effect Ledger + 评估节点接入，并持续复用本状态机的事件模型。
