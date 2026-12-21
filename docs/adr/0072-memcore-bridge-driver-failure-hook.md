# ADR-0072：memcore 只读导出桥 + MissionDriver 自动失败捕获 hook

> [English](0072-memcore-bridge-driver-failure-hook.en.md) | 中文

- 状态：Accepted；日期：2026-12-20；里程碑：M4 `0.4.0-alpha.0`

## 实现

### MemcoreBridge（`src/memory/memcore-bridge.js`）

- `new MemcoreBridge({memoryService, file?})`；`exportReadOnly({scope?,includePending=false,file?})`：
  - 通过 `MemoryService.export` 取 approved（默认不含 pending）记录；
  - 防御性二次扫描 content/summary，含敏感凭据抛 `MEMORY_SENSITIVE_REJECTED`；
  - 每行 JSONL `{type:'cairnline.memory.export.v1', record:{id,scope,kind,content,summary,refs,source,confidence,importance,topic,createdAt,expiresAt}, readOnly:true}`；
  - 只写外部导出文件，**不写 memcore 数据库**；返回 `{count,bytes,file,records}`。
- 导出 `MemcoreBridge`。
- 证据：`tests/memory-service.test.js` 第 5 个测试（approved 导出 JSONL、readOnly/type 字段、pending 不导出、手工注入敏感记录被拒）。

### MissionDriver 自动失败捕获 hook（`src/mission/driver.js`）

- `new MissionDriver({runtime, proposalPipeline?})`：传入 `ProposalPipeline` 时自动捕获失败为 pending_review 提案（不自动生效）。
- `runUntilIdle` 与 `runParallel` 的：
  - worker throw → `failAttempt` 后 `recordFailure`（source='mission-driver'，category/worker-error，targetVersion=worker.id，taskGoal=ready.goal）；
  - evaluator throw → `recordEvaluation` 后 `recordFailure`（evaluator-error，targetVersion=evaluator.id）；
  - verdict != pass → `recordFailure`（evidence=verdict.evidence，reason=verdict.reason，targetVersion=evaluator.id）。
- `_captureFailure` 异常隔离，不破坏 driver；无 proposalPipeline 无额外行为。
- 证据：`tests/driver-proposal-hook.test.js` **2/2**（worker permanent failure → tool-misuse/skill-draft pending_review、applied=false、evidence/targetVersion；evaluation fail → spec-misunderstanding/eval-case、evidence 保留、rubric 含失败原因、applied=false）。

## 仍未完成

- memcore 反向 recall/query 适配（当前只读导出）；memcore 实际 CLI 端到端；失败自动 hook 的 review UI；accepted proposal → PR/eval suite/skill 版本化合入；完整基线对比。
