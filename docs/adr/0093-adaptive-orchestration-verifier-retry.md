# ADR-0093：自适应编排路由（OrchestrationPolicy / AutoPilot v2）与验证器驱动重试

状态：Accepted；日期：2026-12-26；里程碑：M4 `0.4.0-alpha.0`

## 背景

真实 provider A/B 已经说明：脚手架不提高模型单次能力上限；在简单/单次可解任务上编排只是开销（stage1/stage2 code-repair 的 no-gap、stage3 parallel-conflict/restart-resume 的 no-gap）。此前 AutoPilot 只按长任务关键词打分（score≥4 且 signals≥2），对「什么任务值得编排」没有分层；同时 evaluator 失败后，下一 attempt 的 handoff 虽然带 `failure.reason`，但**丢弃了结构化失败证据**（哪条断言、期望/实际、ref），worker 无法据此定向修复。

## 决策

### 1. 自适应编排路由（`src/orchestration/policy.js`）

让 harness 在每次任务入口决定模式，而不是默认把所有任务都塞进 mission：

| 模式 | 何时 | 行为 |
|---|---|---|
| `single-pass` | 简单、短、无验证/多文件/长上下文/重试信号（默认） | 不创建 mission、不注入编排提示、不付编排税 |
| `mission` | 长任务信号（`detectLongTask`）、多文件/多阶段且足够复杂、长上下文（prompt≥1200 chars 或 contextTokens≥60k）、显式编排请求、或**已有失败尝试且可验证/多文件/长任务**（verifier-guided retry） | 持久 mission + 独立 evaluator + 重试/恢复 |
| `best-of-n` | 可验证（测试/验收/断言/lint 等信号或 `verifiable:true`）**且**复杂（多文件/长任务/长 prompt/显式 candidates） | 记录 candidates（默认 3，clamp 2–5，可由 budget.maxCandidates 限制）；只有有可信验证器时才多采样 |

- `detectLongTask` 从 `auto-pilot.js` 移入该模块并由 auto-pilot 重新导出，保持向后兼容。
- 只做记忆的任务（如「回忆上次会话的结论」）返回 `single-pass` + `needsMemory:true`（不付 mission 税，但保留记忆 seam 提示）。
- 预算守卫：`budget.allowOrchestration === false` 或 `remainingCostMicros <= 0` 时降级为 `single-pass`（`downgraded:true`）。
- 显式 `explicit: 'single-pass' | 'mission' | 'best-of-n'` 优先。
- 纯函数、确定性、不调用模型/不执行工具；返回 `{ mode, candidates, needsMemory, verifiable, signals, reasons, ... }`。

### 2. AutoPilot v2 接入（`src/autopilot/auto-pilot.js`）

`AutoPilot.observe` 现在调用 `decideOrchestration({ prompt, detection, ...config.routing })`：
- `single-pass` → `{ action:'none', detection, routing }`，不创建 mission；
- `mission` / `best-of-n` → 按原 assist/auto 流程创建 mission plan，notice 增加 `Routing: <mode> ...` 行，返回值带 `routing`（`best-of-n` 带 candidates）。保留原有 confirm/arm/start 行为与计划结构。

### 3. 验证器驱动重试（`src/mission/handoff.js` + `src/mission/driver.js`）

- `buildHandoff` 的 `failure` 现在携带 `{ attemptId, reason, evaluationId, evaluatorId, evidence }`，其中 `evidence` 是经过字段白名单与长度截断（≤20 条、字符串≤500 字符）的**结构化失败证据**（`note/reason/message/ref/category/retryable/check/passed/expected/actual/hash`），不再只保留带 hash 的 `evidenceRefs`；`formatHandoff` 渲染 `Verification failure evidence:` 列表。
- `MissionDriver.runUntilIdle` 与 `runParallel` 在 `worker.run(input)` 中新增 `verificationFeedback` 字段：上次失败的 evaluator 结构化 failure；若上次是 worker 失败但无 evaluation，则回退为 `{ attemptId, reason: exitReason, evidence: [] }`；首次尝试为 `null`。两种 driver 返回值新增 `feedbackDeliveries` 计数。
- 真实 worker 适配器（`AutoPilotRunner` / `DshSubagentAdapter`）通过 `formatHandoff(handoff)` 把失败证据渲染进重试 prompt；evaluator 通过后任务 `done`，不再重试。

## 为什么这样做

- 编排的收益来自「把算力换确定性 / 跨时间不丢状态」；没有验证器的多采样不会自动更强，没有难度的任务编排只会更慢更贵。
- 把「路由」做成代码里的确定性策略而不是提示词，可测试、可预算约束、可审计。
- 让 evaluator 的失败证据进入下一 attempt，是 verifier-in-the-loop 的最小闭环；没有证据回灌，重试只是重复采样。

## 证据

- `tests/orchestration-policy.test.js` 7 项：简单提示（中英）single-pass；memory-only 提示 single-pass+needsMemory；可验证复杂任务 best-of-n（candidates 默认 3、clamp 2–5、budget.maxCandidates 限制、files 数组计数）；长多阶段任务 mission；失败后重试升级 mission（verifier-guided-retry）；预算封顶降级、显式 override；AutoPilot v2 集成（简单/记忆提示不建 mission；长任务 planned+routing mission；可验证复杂任务 planned+routing best-of-n candidates=3，notice 含 Routing 行）。
- `tests/verifier-retry.test.js` 3 项：runUntilIdle / runParallel 第二次 attempt 收到 `verificationFeedback`（含 reason/evaluatorId/evidence note/ref/category/expected/actual），首次为 null，`feedbackDeliveries=1`，trace 为 `fail→pass`，通过后任务 done 不再重试；`formatHandoff` 渲染失败证据；白名单过滤不复制额外字段。
- 全套 `tests/autopilot.test.js` 保持通过；全量 `node --test` **342/342 pass**；`check.mjs` **198 JS modules**；`eval.mjs` exit 0。

## 局限与后续

- `best-of-n` 目前只做路由决策与候选数记录，**尚未接入实际并行采样/验证器选优执行器**；AutoPilot 仍创建 3 任务 analyze→implement→verify plan（未自动展开 N 个候选）。
- 路由是确定性启发式（关键词/长度/文件数/显式标志），可能误判；可由调用方传 `verifiable/needsMemory/longContext/files/failedAttempts/explicit` 修正，后续可接入历史任务成功率训练轻量路由器。
- `verificationFeedback` 只传最近一次失败；完整历史仍在 `handoff.evidenceRefs`/runtime evaluations。Worker 适配器若不使用 `formatHandoff` 或不读取 `verificationFeedback` 则不会自动利用，需要适配器遵循契约。
- 尚未用真实 provider 重新测 AutoPilot v2 与 verifier retry 的任务级收益（本轮为确定性单测+现有真实数据解释）；下一步应在 p<1 的可验证真实任务上做 A/B（同预算单 pass vs verifier retry vs best-of-k）。
