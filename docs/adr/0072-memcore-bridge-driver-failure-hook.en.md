> [中文](0072-memcore-bridge-driver-failure-hook.md) | English

# ADR-0072: memcore Read-Only Export Bridge + MissionDriver Automatic Failure Capture Hook

- Status: Accepted; Date: 2026-12-20; Milestone: M4 `0.4.0-alpha.0`

## Implementation

### MemcoreBridge (`src/memory/memcore-bridge.js`)

- `new MemcoreBridge({memoryService, file?})`; `exportReadOnly({scope?,includePending=false,file?})`:
  - Retrieves approved records (excluding pending by default) via `MemoryService.export`;
  - Defensive second scan of content/summary; throws `MEMORY_SENSITIVE_REJECTED` if sensitive credentials are present;
  - Each JSONL line: `{type:'cairnline.memory.export.v1', record:{id,scope,kind,content,summary,refs,source,confidence,importance,topic,createdAt,expiresAt}, readOnly:true}`;
  - Writes only to the external export file, **does not write to the memcore database**; returns `{count,bytes,file,records}`.
- Exports `MemcoreBridge`.
- Evidence: `tests/memory-service.test.js` 5th test (approved export JSONL, readOnly/type fields, pending not exported, manually injected sensitive record rejected).

### MissionDriver Automatic Failure Capture Hook (`src/mission/driver.js`)

- `new MissionDriver({runtime, proposalPipeline?})`: when a `ProposalPipeline` is passed, automatically captures failures as pending_review proposals (not auto-applied).
- In `runUntilIdle` and `runParallel`:
  - worker throw → `failAttempt` then `recordFailure` (source='mission-driver', category/worker-error, targetVersion=worker.id, taskGoal=ready.goal);
  - evaluator throw → `recordEvaluation` then `recordFailure` (evaluator-error, targetVersion=evaluator.id);
  - verdict != pass → `recordFailure` (evidence=verdict.evidence, reason=verdict.reason, targetVersion=evaluator.id).
- `_captureFailure` is exception-isolated and does not break the driver; no extra behavior when there is no proposalPipeline.
- Evidence: `tests/driver-proposal-hook.test.js` **2/2** (worker permanent failure → tool-misuse/skill-draft pending_review, applied=false, evidence/targetVersion; evaluation fail → spec-misunderstanding/eval-case, evidence preserved, rubric includes failure reason, applied=false).

## Still Incomplete

- memcore reverse recall/query adaptation (currently read-only export only); actual memcore CLI end-to-end; review UI for the automatic failure hook; accepted proposal → PR/eval suite/skill versioned merge; full baseline comparison.
