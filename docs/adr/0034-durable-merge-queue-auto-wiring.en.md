> [中文](0034-durable-merge-queue-auto-wiring.md) | English

# ADR-0034: MergeQueue Persistence + Parallel Driver Auto-Enqueue (M3 Slice 3)

- Status: Accepted; Date: 2026-12-20; Milestone: M3 `0.3.0-alpha.0` in progress

## Implementation

- `MergeQueue({..., queueFile?})`: when `queueFile` is set, atomically write `{version:1,targetBranch,queue,integrated,history}` after every enqueue/merge/conflict/error (tmp+rename); on construction, if the file exists, restore queue/integrated/history; a corrupted file is treated as an empty queue (the integration branch remains authoritative). After restart, pending items and head-of-queue conflict items continue to be processed.
- `MissionDriver.runParallel` adds new options `mergeQueue` and `resolveMergeConflict`: when a worker evaluation passes and `output.branch` or `output.commit` exists, collect the candidate; after all in-flight pipelines finish, enqueue in completion order and `drain({resolve: resolveMergeConflict})`; the return value adds `mergeResults` and `mergePending` (when a conflict is unresolved, pending>0 and the result is conflict). Conflicts do not cause `runParallel` to reject, and mission task status is still determined by evaluation; head-of-queue conflicts are subsequently handled by the resolver or manually.
- Evidence: `tests/merge-persistence.test.js` 3/3; `evals/suites/m3-merge-persistence.mjs` 3/3 → `evals/reports/m3-merge-persistence.{json,md}`; full repository tests 117/117. Coverage: queue/integrated/history recovery across restarts; conflict item persisted at head of queue and completed by the resolver after restart; pass branches from two parallel workers are automatically enqueued and integrated into `cairnline/integration`, with the main workspace unchanged.

## Not Implemented

- Automatic orchestration of conflict tasks / HITL escalation, automatic retry policies for failed/errored items;
- Single-writer lock / file lock for multi-process concurrent access to the same queueFile, and idempotent deduplication of queue items;
- Container backend (required for M3), local small models / external APIs, non-DSH adapters, cross-process task board lease locks.
