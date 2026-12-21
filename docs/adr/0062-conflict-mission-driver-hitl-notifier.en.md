> [中文](0062-conflict-mission-driver-hitl-notifier.md) | English

# ADR-0062: Real-driven conflict mission completion + HITL notification outbox/webhook (M3 slice 26)

- Status: Accepted; Date: 2026-12-20; Milestone: M3 `0.3.0-alpha.0`

## Implementation

### `MergeQueue.driveConflictMission({runtime,itemId,worker,evaluator,maxSteps=200})` (`src/mission/worktree.js`)

- Validates runtime/worker.run/evaluator.evaluate;
- Reloads inside the queue lock: finds the mission corresponding to `conflictMissions[itemId]`; if draft, calls `armMission` + `startMission` and sets `state:'running'`; if running, continues; if there is no dispatch, returns null;
- Calls the real `MissionDriver.runUntilIdle(missionId,{worker,evaluator,maxSteps})` (claim→worker→submit→evaluator→recordEvaluation);
- Writes back `conflictMissions[itemId]` inside the lock: `state=finalMission.status`, `missionUpdatedAt`, `completionAuthority:'mission-runtime'`; on completed, sets `missionCompleted=true` and `missionCompletedAt`;
- Notifies after task completion:
  - `this.notifier.notify({type:'conflict_mission.completed',itemId,missionId,taskId,state})` (failure does not affect task completion);
  - `onConflictMissionCompleted(event)` callback;
- **Still does not automatically resolve escalation**: the resolved state is only written by the real queue resolver or manual dashboard resolve; task completion and merge conflict resolution remain independent authorities to avoid false completion.

### Notifiers (`src/mission/notifier.js`, exported from `src/index.js`)

- `JsonlOutbox({file})`: `notify(event)` appends `{at,...event}` to the JSONL outbox; `list()` reads it;
- `HttpNotifier({url,token?,timeoutMs=5000,fetchImpl=fetch})`: JSON POST webhook (optional Bearer token), throws `NOTIFY_FAILED` on non-2xx, AbortController timeout;
- `CompositeNotifier([...])`: sequential dispatch; `notify` failures are isolated by the caller as needed;
- `MergeQueue({notifier})`: sends `escalation.open` in `_openEscalation` (Promise failures are isolated and do not break queue state); sends `conflict_mission.completed` when `driveConflictMission` completes.

## Evidence

- `tests/conflict-mission-drive.test.js` **2/2**:
  1. drain produces escalation/item two → dispatch autoStart → `driveConflictMission` really drives FunctionWorker/Evaluator → mission completed, conflictMission.state='completed', missionCompleted=true, escalationResolved=false, escalation still open; outbox contains `escalation.open` and `conflict_mission.completed`; reopening MergeQueue preserves completed persistence; onConflictMissionCompleted callback receives the event;
  2. `HttpNotifier` local HTTP webhook receives the JSON event and Bearer works correctly (returns 204 → ok); `NOTIFY_FAILED` mapping; driveConflictMission returns null when there is no dispatch.

## Still Incomplete

- General task board/ledger (MissionRuntime events/missions/ledger) cross-process instance single-writer lock and formal lease protocol; currently there are still Queue/Supervisor local locks;
- Acceptance of installation from the release zip on another completely fresh, cache-free, network-free clean machine;
- M3 restart-and-resume comprehensive acceptance, M3 acceptance report, and `0.3.0-beta` release;
- Conflict task worker is not yet automatically linked with the real resolver/integrated worktree (currently drive only completes the task and notifies, and does not replace the resolver in resolving git conflicts); QEMU container guest worker is still root; the TinyStories local model is not an instruction-following assistant.
