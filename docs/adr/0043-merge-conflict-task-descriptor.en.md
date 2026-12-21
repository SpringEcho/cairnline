> [中文](0043-merge-conflict-task-descriptor.md) | English

# ADR-0043: Conflict Resolution Task Descriptor + Escalation Notification Callback (M3 Slice 12)

- Status: Accepted; Date: 2026-12-20; Milestone: M3 `0.3.0-alpha.0` in progress

## Implementation

- `MergeQueue({..., onEscalation?})`: calls `onEscalation({...entry})` once when a new open escalation is created; reusing/updating conflicts for the same open escalation does not trigger repeated notifications; errors thrown by the callback are caught and do not affect conflict handling or queue state.
- `MergeQueue.conflictTaskFor(itemId)`: for an open escalation, returns a restricted conflict resolution task descriptor:
  `{id:'conflict-task:<itemId>', kind:'conflict-resolution', goal:'Resolve merge conflict for <itemId> on <files>', conflicts, ref, taskId, attemptId, maxAttempts:2, allowedActions:['read','edit','test'], escalationId}`; returns null when there is no open escalation; returns null after the resolver completes the merge.
- Evidence: `tests/escalation-task.test.js` 2/2; `evals/suites/m3-escalation-task.mjs` 2/2 → `evals/reports/m3-escalation-task.{json,md}`; full repository tests 147/147.

## Not Implemented

- The descriptor returned by conflictTaskFor is not yet automatically submitted to MissionRuntime/the scheduler or dispatched to a HITL UI/approval; notifications are local callbacks only;
- Self-contained container backend/actual container execution/adapter, bundling of local small models, plugin automatic supervisor timer/multi-instance lock, task board cross-process lock, and end-to-end acceptance of full parallel repair remain to be done.
