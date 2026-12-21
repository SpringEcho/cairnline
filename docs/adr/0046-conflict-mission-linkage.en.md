> [中文](0046-conflict-mission-linkage.md) | English

# ADR-0046: Conflict escalation ↔ conflict mission association persistence and resolution write-back (M3 Slice 15)

- Status: Accepted; Date: 2026-12-20; Milestone: M3 `0.3.0-alpha.0` in progress

## Implementation (MergeQueue)

- `conflictMissions` (indexed by itemId) is persisted/reloaded with queueFile, and `status().conflictMissions` exposes a copy.
- When `dispatchConflictTask` creates/reuses a conflict mission, it records `{missionId, taskId, escalationId, state:'draft'|'running', dispatchedAt?, resolvedAt:null}`; `conflictMissionFor(itemId)` returns a copy.
- When the resolver completes a merge or `resolveEscalation` is manually marked, the item's conflictMission is synchronously marked `state:'resolved'` and `resolvedAt` is written (persisted).
- Evidence: `tests/conflict-task-dispatch.test.js` 4/4; full repository tests 151/151.

## Not Implemented

- Only records/marks state; does not actually complete the MissionRuntime conflict mission task (no submit/evaluate mission attempt); no automatic driving, HITL UI/approval; self-contained container backend/actual container execution/adapter, bundled local small model, plugin automatic timer/multi-instance lock, task board lock, and full parallel repair end-to-end acceptance remain to be done.
