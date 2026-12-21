> [中文](0045-conflict-mission-optin-autostart.md) | English

# ADR-0045: Explicit opt-in auto-start for conflict missions (M3 slice 14)

- Status: Accepted; Date: 2026-12-20; Milestone: M3 `0.3.0-alpha.0` in progress
- `MergeQueue.dispatchConflictTask({runtime,itemId,missionIdPrefix,autoStart=false})`: remains draft by default; when `autoStart:true`, after acceptPlan, calls `armMission` + `startMission` according to the current CAS revision, returns `started:true`, and the task becomes ready; an already existing mission is not started again (`started:false`).
- Evidence: `tests/conflict-task-dispatch.test.js` 3/3; full repository tests 150/150.
- Not implemented: automatically driving this conflict mission (requires supervisor/driver coordination), HITL UI/approval, resolver completion write-back to the mission; self-contained container backend, bundling of a local small model, plugin automatic timer/multi-instance lock, task board lock, end-to-end acceptance of full parallel repair.
