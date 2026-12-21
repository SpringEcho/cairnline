> [中文](0044-conflict-task-dispatch.md) | English

# ADR-0044: Materialize conflict escalation as a draft Mission (M3 Slice 13)

- Status: Accepted; Date: 2026-12-20; Milestone: M3 `0.3.0-alpha.0` in progress

## Implementation (`MergeQueue.dispatchConflictTask({runtime, itemId, missionIdPrefix='conflict'})`)

- Requires the runtime to provide createMission/getMission; for the `conflictTaskFor(itemId)` descriptor of an open escalation:
  - missionId = `<prefix>-<itemId>`; if it already exists, return `{missionId, taskId, descriptor, created:false}` without creating a duplicate;
  - otherwise `runtime.createMission({id,goal:descriptor.goal,createdBy:'merge-queue'})` + `runtime.acceptPlan(missionId,{tasks:[{id:descriptor.id,goal,maxAttempts:descriptor.maxAttempts}]})`, returning `created:true`;
  - the mission remains `draft` and the task `pending`, and is **not automatically armed/started** (requires manual/operator approval to start); if there is no open escalation (missing or already resolved), return null.
- Evidence: `tests/conflict-task-dispatch.test.js` 2/2; `evals/suites/m3-conflict-task-dispatch.mjs` 2/2 → `evals/reports/m3-conflict-task-dispatch.{json,md}`; full-repository tests 149/149.

## Not Implemented

- Does not automatically start/schedule this conflict mission, and does not automatically notify the HITL UI/approval; has not connected escalation and `resolveEscalation` completion write-back to mission completion;
- Self-contained container backend/actual container execution/adapter, bundling of local small models, plugin automatic supervisor timer/multi-instance lock, task board cross-process lock, and end-to-end acceptance of full parallel repair remain to be done.
