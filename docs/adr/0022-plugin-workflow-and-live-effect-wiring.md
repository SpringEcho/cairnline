# ADR-0022：插件级 MissionRuntime 接线、cairnline_workflow 工具与 live tools/execute 拦截

> [English](0022-plugin-workflow-and-live-effect-wiring.en.md) | 中文

- 状态：Accepted
- 日期：2026-12-20
- 里程碑：M2 主体第七片（承接 ADR-0016–0021）

## 背景

ADR-0016–0021 的 MissionRuntime / EffectLedger / MissionDriver / DSH subagent adapters / tool-effect interceptor 此前都是库级模块：live 插件没有实例化 MissionRuntime，没有把拦截器挂到 `tools/execute`，也没有从 DSH 工具层驱动 mission 的入口。本 ADR 把这些部件接入插件运行时。

## 插件接线

### 1. MissionRuntime 实例

- `apply(ctx, rawConfig)` 创建 `missionRuntime = new MissionRuntime({ file: path.join(dataDir,'mission','events.jsonl'), budgetCoordinator: missionCoordinator })`。
  - 事件日志独立于预算账本 `ledger/events.jsonl`；目录由 JsonlLog 在写入时自动创建；
  - 自动拥有共享该 JSONL 的 `EffectLedger`；
  - `createMission` 自动在账本打开 `mission:<id>:total`；
  - `claimTask` 带 sessionId 时经 MissionBudgetCoordinator 绑定执行会话到 mission 信封（并持久化 `missions.json`）。
- 生命周期：插件 reload 重新实例化 MissionRuntime 时从同一 JSONL 回放恢复 mission/task/attempt/effect 状态；已有预算账本/绑定不受影响。

### 2. live `tools/execute` 自动 effect 拦截

- `ctx.on('tools/execute', createToolEffectInterceptor({ runtime: missionRuntime }))`。
- 每次 DSH 工具派发：
  - 按 `exec.agent.session.id` 查 `missionRuntime.findActiveAttemptBySession`；
  - 只有该 session 是某个 **active attempt** 的绑定会话时才记录 effect（intent-before-next、成功 commit+resultDigest、isError/throw failed、重放/unknown/未决拒绝见 ADR-0021）；
  - 未绑定 mission 或没有 active attempt 的普通会话直接 `next()` 放行（零行为变化）。
- `cairnline_workflow` 的 `claim` 默认把调用 agent 的 sessionId 传给 `claimTask`，因此 agent 可以在自己会话里认领任务，随后该会话的工具调用自动计入对应 attempt 的 EffectLedger（read-only 工具默认不记录）。

### 3. `cairnline_workflow` 工具

新增自有核心工具（`CAIRNLINE_OWN_TOOLS`/`DEFAULT_CORE_TOOLS` 包含 `cairnline_workflow`），action：
- `create` `{missionId,goal}` → MissionRuntime.createMission（draft）；
- `plan` `{missionId,tasks,planVersion?,expectedRevision?}` → acceptPlan（校验 DAG）；
- `arm`/`start`/`cancel` `{missionId, expectedRevision}` → CAS 状态迁移；
- `claim` `{missionId,taskId,workerId?,sessionId?,ttlMs?}` → claimTask；sessionId 默认调用 agent 的 session；返回 attemptId/epoch/session/lease；
- `submit` `{attemptId,epoch,output?,checkpoint?,handoff?}` → submitAttempt；
- `evaluate` `{missionId?,taskId,attemptId,epoch,evaluatorId?,verdict,evidence?,reason?}` → recordEvaluation；
- `status` `{missionId}` → mission/tasks/attempts/evaluations 摘要（含 revision）；
- `recover` `{missionId?,now?}` → recoverOrphans 并汇总 recovered/effect unknown/retryable；
- `list` → 所有 mission 的 id:status:revision。
- 输出 render 为文本摘要；工具自身不绕过 MissionRuntime 的 CAS/epoch/evidence 校验。
- 注意：工具的 `evaluate` 允许调用方提交任意 evaluatorId/verdict/evidence；独立评估器的权限隔离、评估预算子账户与策略约束仍属后续，不能把该工具当作已完成独立评估的证明。

### 4. 现有行为兼容

- 未认领任何 mission task 的会话：`tools/execute` 拦截器直接放行；`tools/pre-execute` 策略、预算记录、`cairnline_tool_search/activate`、`cairnline_budget`、`cairnline_mission` 行为不变。
- 工具集合新增 `cairnline_workflow`（自有工具，不属于 deny-list）；docs/DETAIL 注明。
- 没有改变 G1–G4 门禁结论或预算默认 advisory。

## 证据

- `tests/plugin.test.js` 新增用例（15/15 通过）：workflow create/plan/arm/start/claim → `tools/execute` listener 存在且自动记录 pwsh effect（mission/attempt/tool/sideEffect/resultDigest）→ claim 绑定 session 到 mission 预算（budget summary 显示 missionAccount）→ 同 callId 重放 `EFFECT_REPLAYED` 且 next 不执行 → submit/evaluate/status completed。
- `evals/suites/m2-workflow-plugin.mjs` → `evals/reports/m2-workflow-plugin.{json,md}`（4/4）：
  1. workflow 生命周期 + 预算绑定；
  2. tools/execute 自动 effect + 重放拒绝；
  3. 非 mission session/只读工具直接放行、mission 日志无 effect/budget 事件；
  4. ttlMs=1 claim 后 recover=1、task ready@1、二次 claim epoch=2；cancel 后 tools/execute 恢复直通。
- 全仓库测试 **76/76**（原 75 + 新增 plugin 用例 1）；其它 eval 套件保持通过。

## 明确未实现 / 后续

- **未在真实 DSH 宿主中做端到端实 provider 测试**（当前使用 FakeCtx/FakeSubagents；live 工具已注册/监听器已挂，但真实 `ctx.subagents` 与真实运行中的 tool dispatch 尚未实跑）。
- 独立评估器隔离与评估预算子账户保护、cairnline_workflow 的权限策略（谁能 create/cancel/evaluate/claim）；
- 后台自动调度器（当前需显式动作/外部调用）、并行 DAG、合并队列、容器隔离、HITL；
- artifact 引用钉住/自动 GC、ACP/CLI/容器 worker adapter、真实 DSH subagent 长任务驱动（需要接 `ctx.subagents`/parent 到 Driver 的装配工具）；
- 拦截器对 eval-only/aux 调用的工具无归属（它们没有 active attempt 绑定，直接放行）。
