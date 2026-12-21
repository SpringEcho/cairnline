# ADR-0025：MissionSupervisor 调度 tick（orphan 恢复、预算恢复自动 resume、可选驱动）

> [English](0025-mission-supervisor.en.md) | 中文

- 状态：Accepted
- 日期：2026-12-20
- 里程碑：M2 主体第十片（承接 ADR-0021/0024）

## 背景

ADR-0024 已把预算耗尽的 mission 自动置 `blocked(reason,details)`，但没有调度器在额度恢复后自动 resume；orphan 恢复与 MissionDriver 推进也需要调用方分别调用。本 ADR 新增一个明确的调度器 `MissionSupervisor`，把“恢复租约 → 预算恢复自动 resume → 可选驱动任务”组合成可重复的 tick。

## 实现（`src/mission/supervisor.js`，自 `src/index.js` 导出）

### 构造

`new MissionSupervisor({runtime, coordinator?, driver?, clock?, maxSteps?=200})`
- `coordinator` 默认取 `runtime.budgetCoordinator`；`ledger` 取 `coordinator.ledger`；
- `driver` 默认 `new MissionDriver({runtime, clock})`；
- `clock` 默认取 `runtime.clock`；不修改 runtime。

### `budgetRecovered(mission)`

返回 boolean，仅当：
1. mission 状态为 `blocked` 且 `blockedReason` 为 `budget-exhausted` 或 `evaluator-budget-exhausted`；
2. `blockedDetails` 含非空字符串 `scopeAccountId` 与 `bucket`；
3. 调度器有 ledger，且该 `scopeAccountId` 账户存在；
4. ledger 对该账户的 `bucket` 限额为 undefined（unlimited）或 `remaining[bucket] > 0`。
非预算阻塞（needs-human/policy-denied 等）、malformed details、无 ledger、未知账户、无 headroom 的都返回 false。

### `tick({worker?, evaluator?, maxSteps?, now?})`（async）

1. `runtime.recoverOrphans({now})`：回收所有过期 active attempt（旧 worker 被围栏、mission/task 状态按 ADR-0016/0021 处理）；记录 `recovered` 与 `recoveredAttemptIds`；
2. 遍历 `runtime.listMissions()`：
   - 若 mission `blocked` 且 `budgetRecovered(mission)` 为 true：调用 `runtime.resumeMission(mission.id,{expectedRevision:mission.revision,at:now})`（正常 CAS），加入 `resumed`；resume 的异常记入 `errors` 并跳过该 mission；
   - 若同时传入 `worker` 且 `evaluator`，且 mission 当前 `running`：调用 `driver.runUntilIdle(mission.id,{worker,evaluator,maxSteps})`，把 `{missionId,status,steps,workerRuns,evaluations}` 加入 `driven`；driver 异常记入 `errors` 并继续下一个 mission；
3. 返回 `{recovered,recoveredAttemptIds,resumed,driven,errors,at}`。

- **不会自动做**：提高预算限额、解除非预算 blocked、重试 failed/completed/cancelled、绕过 CAS。预算补足仍需人工或 workflow `limits`/`resume`。
- 多 mission 隔离：一个 mission 的 driver 错误或永久失败不影响其他 mission；`errors` 只记录 supervisor 层面的异常（resume 失败/driver 抛出未处理异常）。

### `start({intervalMs?,worker?,evaluator?,maxSteps?})` / `stop()`

- `start` 首次返回 true 并以 `setInterval` 周期调用 `tick`；已运行时再次 start 返回 false；timer 使用 `unref()`，不阻止 Node 退出；`stop` 清理 timer 并返回是否停止。
- 当前 **插件不会自动启动 supervisor 定时器**：调用方（测试/未来 Mission Runtime 插件装配/外部守护）需显式 `tick()` 或 `start()`。`start` 不做重叠 tick 互斥；长耗时驱动时调用方应选择足够大的 interval 或直接调用 tick。

### 顺带修复：MissionDriver.recordEvaluation 传 missionId

MissionDriver 在正常与 evaluator-error 两条路径调用 `runtime.recordEvaluation(ready.id, ...)` 时此前没有传 `missionId`，当两个 mission 含有相同的 task id（例如都为 `a`）时，第二个任务会解析到第一个 mission 的 task 导致 `INVALID_STATE`。现在两条路径都传 `missionId`，多 mission 同 task id 可独立评估（由 supervisor 多 mission 夹具覆盖）。

## 证据

- `tests/mission-supervisor.test.js`（4/4）：
  1. 预算 block 等 role bucket 用满时不 resume；`ledger.setLimits` 提额后 tick 自动 resume、状态 running、blockedReason 清空；timer start/stop 幂等；
  2. needs-human、malformed budget block、cancelled 都不 resume；
  3. 到期租约被 recover，再经 FunctionWorker/Evaluator 驱动完成（旧 attempt orphaned、新 attempt settled/epoch 2、task attemptCount 2）；
  4. 两个同名 task id 的 mission：m-fail 永久错误→failed，m-ok→completed，互不影响。
- `evals/suites/m2-supervisor.mjs` → `evals/reports/m2-supervisor.{json,md}`（4/4）。
- 全仓库测试 **87/87**（原 83 + 本 ADR 4）；其它 eval 套件保持通过。

## 明确未实现 / 后续

- 插件/DSH 宿主自动启动 supervisor 定时器与多实例互斥单写者锁（当前显式 tick/start）；
- 自动提额/自动重试策略、失败 mission 的人工介入工作流、HITL 问题；
- evaluator 权限隔离、workflow 工具授权策略、artifact 引用钉住/自动 GC、并行 DAG、合并队列、ACP/CLI/容器 adapter、真实 DSH 宿主 + 实 provider 端到端。
