# ADR-0017：Effect Ledger 与 MissionDriver（可插拔 worker/evaluator 节点）

> [English](0017-effect-ledger-and-mission-driver.en.md) | 中文

- 状态：Accepted
- 日期：2026-12-20
- 里程碑：M2 主体第二片（承接 ADR-0016 MissionRuntime）

## 背景

ADR-0016 交付了事件溯源的 Mission/Task/Attempt 状态机，但还没有副作用账本，也没有驱动 ready 任务执行/评估的编排循环；worker/evaluator 只能由外部手工调用 API。本 ADR 交付第二片：Effect Ledger 与带可插拔适配器的 MissionDriver，为后续真实 DSH subagent/ACP/CLI worker 适配器提供稳定接口。

## 一、Effect Ledger（`src/mission/effect-ledger.js`）

- 事件溯源（`JsonlLog`/file，或共享 MissionRuntime 的同一 JSONL 日志）；状态可回放。
- 事件：`effect.intent`、`effect.committed`、`effect.failed`、`effect.unknown`、`effect.compensated`。
- Effect 记录：`id, missionId, taskId, attemptId, tool, argsDigest, sideEffect(none|idempotent|non-idempotent), idempotencyKey, status(intent|committed|failed|unknown|compensated), externalRef, resultDigest, reason, createdAt, updatedAt`。
- **API**：`beginIntent(...)`（副作用前写；默认幂等键 = `attemptId:tool:toolCallId`，否则用 argsDigest 哈希；相同键返回已有记录并 `replayed:true`）；`commit(...)`（intent 或 unknown → committed，记录 externalRef/resultDigest；已 committed 幂等返回）；`fail(...)`（intent → failed 已知失败）；`markUnknown(...)`（intent/failed → unknown）；`compensate(...)`（unknown/failed/committed → compensated）；`handleOrphanedAttempt(attemptId,{at})`；`list(filter)`。
- **`runToolEffect(ledger, meta, execute, describe)`**：先写 intent，再执行 body；成功 commit（默认 resultDigest 为结果 `stableStringify` 的 sha256；`describe` 可给 externalRef/resultDigest）；body 抛错则写 failed 并重抛；相同幂等键若已 committed 则**不重复执行**（返回 `replayed:true,result:undefined`）；若已 unknown 则抛 `EFFECT_UNKNOWN`，**拒绝自动重试**。不对 exactly-once 做承诺。
- **Orphan 对账**：MissionRuntime `recoverOrphans` 回收超时 attempt 时调用 `handleOrphanedAttempt`：未决 intent 中，`idempotent`/`none` 保持 intent 可重试；`non-idempotent` 标 `unknown`（不自动重试，等待人工/验证器或补偿）；已 committed 不变。结果摘要随 `recoverOrphans` 返回并写入同一日志，重启后 Effect 状态可回放。
- **与 MissionRuntime 集成**：`MissionRuntime` 默认创建并持有 `this.effects`（共享同一日志）；可传入自定义 `effectLedger`；新增 `failAttempt(attemptId,{epoch,reason,retryable})` 处理 worker 自身失败（transient 在 maxAttempts 内重试，永久失败终止任务/mission）。

## 二、MissionDriver（`src/mission/driver.js`）

- **可插拔接口**：
  - `FunctionWorkerAdapter({id, sessionId?, run(input)})`：`run({missionId,task,attempt,runtime,effects})` 返回 `{output, checkpoint?, handoff?}` 或抛错（`error.classification='permanent'` 为永久失败，其他视为可重试）。
  - `FunctionEvaluator({id, evaluate(input)})`：返回 `{verdict:'pass'|'fail', evidence?, reason?}`。
  - 后续真实 DSH subagent / ACP / CLI worker 实现同样的小接口即可；本片只交付确定的进程内适配器，不冒充真实 DSH worker。
- **`MissionDriver.runUntilIdle(missionId,{worker,evaluator,maxSteps=200})`**：
  1. 仅在 mission 为 `running` 时循环；取第一个 `ready` 任务；
  2. `runtime.claimTask`（带 `worker.sessionId` 函数/字符串时绑定执行 session 到 mission 预算信封）；
  3. 调用 `worker.run`：抛错则 `runtime.failAttempt`（可重试/永久），记录 trace 并继续；
  4. 成功则 `runtime.submitAttempt`，调用 `evaluator.evaluate`；evaluator 抛错记成一次 `verdict:'fail'` 的评估（在 maxAttempts 内重试），不吞错；
  5. `runtime.recordEvaluation` 落评估；pass/fail/重试/完成由 MissionRuntime 状态机决定；
  6. 离开 running、无 ready 任务或达到 maxSteps 时返回统计 `{status,steps,workerRuns,evaluations,retries,workerErrors,evaluatorErrors,maxStepsReached,mission,trace}`。
- `MissionDriver` 不绕过 MissionRuntime 的 CAS/epoch/证据校验；trace 只作诊断，不是真源。

## 三、证据

- `tests/effects-driver.test.js`（6/6）：EffectLedger 五态与幂等重放/失败/补偿/非法转移；独立文件持久化重载；`runToolEffect` 不重复执行已 commit、失败写 failed、unknown 拒绝重试；orphan 对账（非幂等 unknown / 幂等 intent / committed 不变）与共享日志重载；MissionDriver 执行 DAG + 验证失败重试 + 3 个 committed effect；worker transient/evaluator 异常重试、worker permanent 直接 failed。
- `evals/suites/m2-effects-driver.mjs` → `evals/reports/m2-effects-driver.{json,md}`（4/4）。
- 全仓库测试 60/60（原 54 + 本 ADR 6）；M2 其它套件保持通过。

## 四、明确未实现 / 后续

- **真实 DSH worker/evaluator 适配器**（subagent/ACP/CLI/容器）尚未接入；当前只有 `FunctionWorkerAdapter`/`FunctionEvaluator` 进程内适配器。
- **自动工具拦截**：尚未把 DSH 每次工具调用自动映射到 EffectLedger；worker/工具体需显式调用 `runToolEffect`（或未来由适配器统一包装）。
- 独立评估子账户自动预算保护、evaluator 模型调用、artifact/checkpoint 哈希可达性校验、handoff 内容重建上下文、自动调度循环（driver 是显式前台驱动）、并行 DAG、合并队列、容器隔离、HITL 均留在后续切片。
- 仍不承诺 exactly-once；只提供可追溯、可判定、可补偿的副作用记录。
