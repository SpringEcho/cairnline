# ADR-0069：M4 失败→提案流水线（人工评审，不自动生效）

> [English](0069-failure-proposal-pipeline.en.md) | 中文

- 状态：Accepted；日期：2026-12-20；里程碑：M4 `0.4.0-alpha.0`

## 实现 `src/learning/proposals.js`

- `FAILURE_CATEGORIES`：spec-misunderstanding / plan-defect / tool-misuse / context-loss / policy-block / eval-ambiguity / unknown。
- `classifyFailure(input)`：显式 category 优先；否则按 reason/error/message 关键词（中英）归类。
- `proposalKindFor(category)`：spec/eval-ambiguity→eval-case；tool-misuse/plan-defect→skill-draft；policy-block→policy-rule；context-loss→context-adjustment；unknown→eval-case。
- `ProposalPipeline({file?,clock?})`：
  - `recordFailure({source,missionId,taskId,attemptId,reason,evidence,targetVersion,category?,taskGoal,taskInput,expected,rubric,steps,match,target,suggestion})`：
    - 写 failure 记录（id/category/source/ids/reason/evidence/targetVersion/createdAt）；
    - 生成 draft proposal：`status:'pending_review'`, `applied:false`, `failureIds`, 证据/目标版本, kind-specific `draft`（eval case / skill steps / policy rule with effect ask / context adjustment）；
    - 落盘 `<dataDir>/learning/proposals.json`（原子 tmp+rename）；
  - `list({status,kind})`, `get(id)`, `status()`（byStatus/byCategory/autoApplied:0）；
  - `review(id,{decision:'accept'|'reject',reviewer,note})`：仅允许 pending_review；写 status/reviewedBy/Note/At；**accepted 仍 `applied:false`**（PR/人工合入后重新评测，不自动改策略/技能）；重复 review 抛 `PROPOSAL_NOT_PENDING`；非法 decision 抛 `PROPOSAL_INVALID_DECISION`；未知 id 返回 null。
- 插件 apply：`ctx.cairnlineProposals = new ProposalPipeline({file:<dataDir>/learning/proposals.json})`。
- 导出：ProposalPipeline、classifyFailure、proposalKindFor、FAILURE_CATEGORIES。

## 证据

- `tests/proposal-pipeline.test.js` **3/3**：分类+kind 映射；recordFailure 产生 pending_review draft（证据/targetVersion/不自动生效）；人工 accept/reject、双审拒绝、非法 decision、未知 id、重新打开持久化。
- 仍未完成：自动从 mission failed attempts 收集并调用 pipeline 的 hook；人工审核 UI；accepted proposal → PR/实际 eval suite 合入；回归门禁；M4 其他项。
