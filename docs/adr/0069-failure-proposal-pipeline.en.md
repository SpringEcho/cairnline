> [中文](0069-failure-proposal-pipeline.md) | English

# ADR-0069: M4 Failure→Proposal Pipeline (Human Review, No Automatic Application)

- Status: Accepted; Date: 2026-12-20; Milestone: M4 `0.4.0-alpha.0`

## Implementation `src/learning/proposals.js`

- `FAILURE_CATEGORIES`: spec-misunderstanding / plan-defect / tool-misuse / context-loss / policy-block / eval-ambiguity / unknown.
- `classifyFailure(input)`: explicit category takes precedence; otherwise classify by reason/error/message keywords (Chinese and English).
- `proposalKindFor(category)`: spec/eval-ambiguity→eval-case; tool-misuse/plan-defect→skill-draft; policy-block→policy-rule; context-loss→context-adjustment; unknown→eval-case.
- `ProposalPipeline({file?,clock?})`:
  - `recordFailure({source,missionId,taskId,attemptId,reason,evidence,targetVersion,category?,taskGoal,taskInput,expected,rubric,steps,match,target,suggestion})`:
    - Write a failure record (id/category/source/ids/reason/evidence/targetVersion/createdAt);
    - Generate a draft proposal: `status:'pending_review'`, `applied:false`, `failureIds`, evidence/target version, kind-specific `draft` (eval case / skill steps / policy rule with effect ask / context adjustment);
    - Persist to `<dataDir>/learning/proposals.json` (atomic tmp+rename);
  - `list({status,kind})`, `get(id)`, `status()` (byStatus/byCategory/autoApplied:0);
  - `review(id,{decision:'accept'|'reject',reviewer,note})`: only pending_review is allowed; write status/reviewedBy/Note/At; **accepted still has `applied:false`** (re-evaluate after PR/manual merge, do not automatically change policies/skills); duplicate review throws `PROPOSAL_NOT_PENDING`; invalid decision throws `PROPOSAL_INVALID_DECISION`; unknown id returns null.
- Plugin apply: `ctx.cairnlineProposals = new ProposalPipeline({file:<dataDir>/learning/proposals.json})`.
- Exports: ProposalPipeline, classifyFailure, proposalKindFor, FAILURE_CATEGORIES.

## Evidence

- `tests/proposal-pipeline.test.js` **3/3**: classification + kind mapping; recordFailure produces a pending_review draft (evidence/targetVersion/no automatic application); manual accept/reject, double-review rejection, invalid decision, unknown id, reopen persistence.
- Still incomplete: hook to automatically collect from mission failed attempts and call the pipeline; human review UI; accepted proposal → PR/actual eval suite merge; regression gate; other M4 items.
