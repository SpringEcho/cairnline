> [中文](0016-mission-runtime-first-slice.md) | English

# ADR-0016: M2 Mission Runtime First Slice — Persistent Task State Machine, Evaluation Records, and Crash Recovery

- Status: Accepted
- Date: 2026-12-20
- Milestone: M2 main body (Mission Runtime after G1–G4 gates)

## Background

ADR-0010/0013/0014/0015 have closed the G1–G4 gates of M2; the next step is the Mission Runtime main body. M2 does not require delivering a complete task engine at once. This ADR defines and delivers the first slice: a recoverable Mission/Task/Attempt event-sourced state machine, independent evaluation records, leases/fencing, bounded retries, and mission budget envelope wiring. The scope is strictly limited; unimplemented capabilities are listed at the end.

## Decision and Implementation

Add `MissionRuntime` in `src/mission/runtime.js` (re-exported from `src/index.js`):

1. **Source of truth and single writer**: Directly reuse Cairnline's `JsonlLog` (append-only JSONL event log); `new MissionRuntime({file})` replays the log to rebuild all state. Every change is validated first, then the event is appended and applied to the in-memory projection; there is no separate SQLite projection (to be added later if needed).
2. **Mission state machine**: `draft → ready(arm) → running(start) → verifying → completed`; side paths `paused(resume)`, `blocked(resume)`, `cancelled`, `failed` terminal states. State transitions must carry `expectedRevision`; a mismatch throws `REVISION_MISMATCH`, and omission throws `REVISION_REQUIRED`; each appended event increments the mission revision by 1.
3. **Plan/DAG**: `acceptPlan(missionId, {tasks:[{id,goal,deps[],maxAttempts}], planVersion})` validates non-emptiness, unique ids, existing dependencies, and acyclicity (`INVALID_PLAN`), and appends a versioned `plan.accepted`. Tasks start as `pending`; while the mission is running, pending tasks whose dependencies are all `done` get `task.ready` appended.
4. **Task/Attempt state machine**:
   - Task: `pending → ready → running → submitted → verifying → done | failed`, with side path `cancelled`.
   - Attempt: `active → submitted → settled | failed`, with side paths `orphaned` (determined by the recoverer)/`cancelled`. Each claim creates a new attempt id, `epoch = attemptCount`, and old attempts are read-only.
   - `claimTask(taskId,{workerId,sessionId,ttlMs})`: requires the mission to be running and the task to be ready; default lease is 120s (`leaseTtlMs`). `heartbeat(attemptId,{epoch,extendMs})` validates the epoch and extends the lease (never shortens it).
   - `submitAttempt(attemptId,{epoch,output,checkpoint,handoff})`: requires the epoch to be current and the attempt to be active; a stale epoch throws `FENCED`. Saves output/checkpoint/handoff on the attempt.
   - `recordEvaluation(taskId,{attemptId,epoch,evaluatorId,verdict,evidence,reason})`: requires the task to be submitted, the attempt to be submitted, and the epoch to be current; `verdict` is `pass|fail`. **pass must carry at least one evidence item with a non-empty `hash`** (otherwise `EVIDENCE_REQUIRED`, and no event is written and no state changes). pass → task done, attempt settled; fail → attempt failed, and if `attemptCount < maxAttempts` the task returns to ready (next claim epoch+1), otherwise the task fails and `mission.failed` is appended. After all tasks are done, `mission.verifying` is appended followed by `mission.completed`.
5. **Cancellation propagation**: `cancelMission(missionId,{expectedRevision,reason})` appends `attempt.cancelled` (for active attempts) and `mission.cancelled` for a non-terminal mission; after application, all non-terminal tasks (including pending) are marked cancelled. Repeated cancellation of a terminal mission throws `INVALID_STATE`.
6. **Lease/crash recovery**: `recoverOrphans({now, missionId})` marks all `active` attempts with `leaseExpiresAt <= now` as `orphaned` with end reason `lease-expired`; the corresponding task returns to `ready` if retry budget remains, otherwise becomes `failed` and `mission.failed` is appended. After recovery, heartbeat/submit on old attempts is rejected (`ATTEMPT_NOT_ACTIVE` or `FENCED`); re-claiming yields a new attempt id and epoch+1. After replay, `new MissionRuntime({file})` can continue execution or recovery.
7. **Mission budget wiring (optional)**: When a `budgetCoordinator` (`MissionBudgetCoordinator`) is passed at construction, `createMission` also opens `mission:<id>:total` in the ledger; if `claimTask` carries a `sessionId`, it calls `coordinator.bindSession(missionId, sessionId,{role:'execution'})` so that the execution session and its aux roll up to the mission total. Without a coordinator, MissionRuntime is fully independent and only maintains task state.
8. **Query API**: `getMission`, `getState` (deep copy of mission/tasks/attempts/evaluations), `listTasks`, `listAttempts`, `listEvaluations`, `listMissions`.

## Evidence

- `tests/mission.test.js` (6/6): lifecycle DAG/retry/evaluation evidence/completion; CAS and invalid plan; cancellation propagation; crash recovery + old worker fencing + new epoch completion + reload again; orphan retry exhaustion fails mission; MissionBudgetCoordinator integration (mission total + worker session parent).
- `evals/suites/m2-mission.mjs` → `evals/reports/m2-mission.{json,md}` (4/4): lifecycle DAG/retry, CAS/evidence, crash recovery/fencing, budget envelope.
- Repository test total 54/54 (including the original 48 + mission 6).

## Explicitly Not Implemented (Subsequent Slices)

- WorkerAdapter that actually invokes DSH worker/subagent, execution nodes, and evaluation node executors;
- Effect Ledger (tool side-effect intent/commit/compensation), artifact hash verification, and integrity verification of checkpoint references (currently only the checkpoint object is saved; workspace commit/artifact reachability is not verified);
- Automatic creation/budget protection of independent evaluation sub-accounts and evaluator model invocation;
- Handoff structured context reconstruction, structured compaction, and automatic scheduling loop after task-level lease reclamation (currently `recoverOrphans` is an explicit recovery call);
- Merge queue, worktree/container isolation, Human-in-the-loop questions, task-level concurrency/parallel DAG;
- Plugin runtime tool interface (currently a library-level export; mission actions are not yet exposed as DSH tools; `cairnline_mission` still only manages the budget envelope).

## Consequences

- For the first time there is a replayable, CAS-capable, fenceable, recoverable persistent Mission/Task/Attempt state machine, wired through to the G4 mission budget envelope.
- It is still a library-level first slice, not a complete task executor; subsequent work should prioritize the WorkerAdapter execution node + Effect Ledger + evaluation node integration, and continue reusing this state machine's event model.
