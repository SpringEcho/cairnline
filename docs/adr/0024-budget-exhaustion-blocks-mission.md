# ADR-0024：预算耗尽自动阻塞 Mission（evaluator-budget-exhausted / budget-exhausted）

> [English](0024-budget-exhaustion-blocks-mission.en.md) | 中文

- 状态：Accepted
- 日期：2026-12-20
- 里程碑：M2 主体第九片（补齐 ADR-0005/ADR-0023 的预算耗尽运行时动作）

## 背景

ADR-0023 让 execution/evaluation 子账户在 enforce 模式下拒绝超额预留，但 `llm/stream` 只抛出 `CAIRNLINE_BUDGET_EXHAUSTED`，MissionRuntime 仍显示 `running`；调度器/操作者无法从 mission 状态得知已被预算阻塞。本 ADR 在插件 `llm/stream` 预留失败路径中把 mission 自动置为 `blocked(reason)`。

## 实现

### 1. MissionRuntime 内部预算阻塞

- 新增 `blockMissionForBudget(missionId, {reason='budget-exhausted', details=null, at})`：
  - 只对 `running` / `paused` / `verifying` 的 mission 追加 `mission.blocked` 事件（`actor:'budget-guard'`，带 `reason` 与 `details`）；已 blocked 或终态（completed/failed/cancelled）不覆盖、直接返回当前 mission；不存在返回 null；
  - 与人工 `blockMission` 不同，不需要调用方 `expectedRevision`（系统内部事件，单写者顺序下生成）；事件仍持久化在 `mission/events.jsonl`，重载恢复；
  - `_apply('mission.blocked')` 保存 `blockedReason` 与 `blockedDetails`；`mission.resumed` 清除两者（人工/工作流 `resume` 需带 expectedRevision）。
- `cairnline_workflow`：`status` 输出新增 ` blockedReason=<reason>`（仅 blocked 时）；action 新增 `resume`（调用 `resumeMission`，需 expectedRevision）配合人工提额后恢复。

### 2. 插件 `llm/stream` 预留失败 → 阻塞 mission

- 当 `ledger.reserve` 返回 `!ok` 时，在抛出原有 `CAIRNLINE_BUDGET_EXHAUSTED` 之前：
  1. 解析涉及的 mission/role：
     - `scopeAccountId` 匹配 `mission:<id>:execution|evaluation` → 直接取 missionId 与 role；
     - 或从 `scopeAccountId` 的 `mission:<id>:total` 前缀取 missionId；
     - 否则从 sessionId 经 `missionCoordinator.missionIdForSession` / `roleForSession` 查找（覆盖 session 自身限额或 aux 子限额先被拒绝的情况）。
  2. 若处于 `evaluator` role → reason=`evaluator-budget-exhausted`；否则 reason=`budget-exhausted`；
  3. 调用 `missionRuntime.blockMissionForBudget(missionId, {reason, details:{bucket,scopeAccountId,accountId,sessionId,purpose}})`；
  4. 继续抛出原错误（错误消息/恢复提示不变）；阻塞钩子内部异常被捕获，绝不掩盖原始预算拒绝。
- **角色父链修复**：`llm/stream` 的 mission attach 逻辑此前会在每次调用时把 `session:<id>` 的 parent 强制设为 `mission:<id>:total`，导致已绑定 `mission:<id>:evaluation` / `:execution` 的 session 被拉回 total（ADR-0023 的 role 边界失效）。本 ADR 修复：若 session 已经挂在 `mission:<id>:` 下的任何子账户（含 role child），不再 reparent；只对尚未挂到该 mission 的 session 挂 total。
- **advisory 模式**：reserve 不拒绝，不会触发阻塞；账本仍记录超限预留（ADR-0011）。

## 证据

- `tests/budget-blocks-mission.test.js`（4/4）：
  1. `blockMissionForBudget` 在 running 上带 reason/details 阻塞、JSONL 重载恢复、重复阻塞保持首个 reason、`resumeMission` 清空 reason/details、取消后/不存在 mission 不阻塞；
  2. enforce + roleBudgets：绑定 evaluation session 的 LLM 预留超 150 tokens → 抛 `CAIRNLINE_BUDGET_EXHAUSTED`，mission 状态 `blocked blockedReason=evaluator-budget-exhausted`，事件 details scope=`mission:m-eval:evaluation`、bucket=tokensIn、sessionId=eval-stream；
  3. enforce：execution session 超 850 tokens → `blockedReason=budget-exhausted`，scope=`mission:m-exec:execution`；
  4. advisory：超限 evaluation 流仍成功结算返回 usage，mission 保持 `running` 且无 blockedReason。
- `evals/suites/m2-budget-blocks.mjs` → `evals/reports/m2-budget-blocks.{json,md}`（4/4）。
- 全仓库测试 **83/83**（原 79 + 本 ADR 4）；其它 eval 套件保持通过。

## 明确未实现 / 后续

- 自动 unblock/重试调度：当前预算补足后需要人工或工作流 `resume`（带 expectedRevision）；尚无自动重试或通知；
- 预算耗尽触发时若 mission 没有绑定 session/role 记录则不会阻塞（仅抛原错误）；其他非 `llm/stream` 的预算拒绝路径（如未来工具/内嵌调用）尚未接 blocked；
- evaluator 权限隔离、workflow 工具授权策略、artifact 引用钉住/自动 GC、后台调度、并行 DAG、合并队列、HITL、真实 DSH 宿主 + 实 provider 端到端仍属后续。
