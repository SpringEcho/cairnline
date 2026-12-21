# ADR-0019：DSH Subagent Worker/Evaluator 适配器

> [English](0019-dsh-subagent-adapters.en.md) | 中文

- 状态：Accepted
- 日期：2026-12-20
- 里程碑：M2 主体第四片（承接 ADR-0017/0018）

## 背景

ADR-0017 的 MissionDriver 只带确定性的进程内 `FunctionWorkerAdapter`/`FunctionEvaluator`；真实运行时需要把 DSH 的 subagent 服务接入 worker/evaluator 节点。DSH 提供 `ctx.subagents.startActivation({provider,label,name,prompt,parent,delivery,...})`（`@deepseek-ai/dsh-subagent`），返回 `{childId,name,messageId?,result,dispose}`，`result` 解析为 `{output:ContentBlock[], structured?, diagnostic?, stopReason}`。本 ADR 交付不导入任何 `@deepseek-ai/*` 运行时依赖的适配器，服务与父 agent 均由调用方注入。

## 接口与行为

新增 `src/mission/dsh-subagent-adapter.js`（从 `src/index.js` 导出）：

### DshSubagentWorkerAdapter

- 构造：`{id?, subagents, parent, provider='spawn', name?, label='cairnline-worker', delivery='caller', agentOptions?, signal?, promptBuilder?}`；要求 `subagents.startActivation` 为函数、存在 `parent`。
- `run({missionId,task,attempt,handoff,runtime,effects})`：
  - 默认 prompt 包含 missionId、task.id、task.goal；若传入 handoff（由 MissionDriver 在 claim 前从上一 attempt 派生）则附带 `formatHandoff(handoff)`；
  - 调用 `startActivation({provider,label,prompt,parent,delivery,name?,agentOptions?,signal?})`，默认 `delivery:'caller'`（调用方等待结果，不向父级发通知）；
  - 等待 `activation.result`；若 `stopReason` 存在且不是 `completed`，抛 `SUBAGENT_FAILED`（带 stopReason/diagnostic）；
  - 成功时：若 `structured` 是含 `output`/`checkpoint`/`handoff` 任一字段的对象，直接归一化为这些字段；否则把 `output` 文本块拼接或 structured 原样作为 `output`，checkpoint 设为 `{sessionSeq:0, childId}`（若存在 childId）；
  - **无论成功或失败**，`finally` 调用 `activation.dispose?.()` 释放该 activation（清理错误不覆盖原结果/异常）。
- 仍实现 MissionDriver 的 worker 接口；worker 抛出的 `SUBAGENT_FAILED` 默认被 Driver 视为 transient（可在 error 上设 `classification='permanent'` 终止）。

### DshSubagentEvaluator

- 构造：`{id?, subagents, parent, provider='spawn', name?, label='cairnline-evaluator', delivery='caller', agentOptions?, signal?, artifacts?, promptBuilder?}`。
- `evaluate({missionId,task,attempt,...})`：
  - 默认 prompt 要求独立判断任务是否完成，只返回 JSON `{verdict:'pass'|'fail', evidence:[{hash,...}], reason}`；prompt 包含 task.goal、attempt.output/handoff/checkpoint；
  - 优先使用 `result.structured`；否则从最终文本提取 JSON（支持 ```json 代码块或首尾 `{}` 提取）；
  - `verdict` 不是 pass/fail 或 JSON 无法解析 → `INVALID_EVALUATION`；
  - `verdict:'pass'` 但没有合法 evidence 时：若配置了 `artifacts`（ArtifactStore），把 evaluator 输出存入并生成 `sha256:<hex>` evidence；否则用输出文本 `sha256Hex` 生成合成 `sha256:<hex>` evidence（未配置 store 时 MissionRuntime 只检查非空 hash）；
  - 同样在 `finally` 中 dispose；非 completed stopReason → `SUBAGENT_FAILED`。

### 与 MissionDriver/MissionRuntime 集成

- 可直接把两个适配器传给 `MissionDriver.runUntilIdle`；worker agent 结果存入 attempt.output/checkpoint/handoff，evaluator 结果经 `recordEvaluation` 校验后落库；
- MissionDriver 在 claim 前生成 handoff，因此重试的 worker activation prompt 含上一 attempt 的失败/已完成/剩余/决策/证据/checkpoint 简报（ADR-0018）；
- 配合 `ArtifactStore` 时 evaluator 合成的 pass evidence 可在 `recordEvaluation` 的 artifact 哈希校验中通过。

## 证据

- `tests/dsh-subagent-adapter.test.js`（4/4）：worker 结构化结果 + prompt 含 task/handoff + 参数/释放；worker 文本块拼接 + 非 completed 抛 `SUBAGENT_FAILED` 且仍 dispose；evaluator 解析 structured/fenced JSON、pass 无 evidence 时使用 ArtifactStore 合成真实 artifact evidence、显式 evidence 透传、invalid verdict 拒绝、每次 dispose；MissionDriver + DSH 适配器端到端（首次失败、重试 worker prompt 带 handoff、第二次 pass、artifact evidence 通过校验、任务完成）。
- `evals/suites/m2-dsh-adapters.mjs` → `evals/reports/m2-dsh-adapters.{json,md}`（4/4）。
- 全仓库测试 68/68（原 64 + 4）；其它 eval 套件保持通过。
- **测试范围说明**：使用 `FakeSubagents` 模拟 DSH 文档化的 activation 形状（`startActivation` 返回 `{childId,name,result,dispose}`，result 为 `{output,structured?,diagnostic?,stopReason}`）；尚未在真实 DSH 宿主中通过 `ctx.subagents` 做集成运行。真实启动/容量/权限/租户等由 DSH subagent 服务负责。

## 明确未实现 / 后续

- 真实 DSH 宿主集成与实 provider 长任务测试（需把 `ctx.subagents`/parent agent 传入，或由插件自动装配适配器）；
- activation 的 child session 尚未自动绑定到 mission 预算信封（DSH subagent 的 sessionId/childId 映射需调用方或后续插件接线处理）；
- evaluator 独立预算子账户自动保护、自动工具→EffectLedger 拦截、workspaceCommit 的 git 校验、artifact 配额/GC、后台自动调度、并行 DAG、合并队列/容器/HITL 仍未实现；
- 仍不承诺 exactly-once；DSH subagent 本身可能产生外部副作用，需由 worker 用 `runToolEffect` 记账并在恢复时按 EffectLedger 规则处理。
