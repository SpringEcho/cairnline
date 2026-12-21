> [中文](0025-mission-supervisor.md) | English

# ADR-0025: MissionSupervisor scheduling tick (orphan recovery, automatic resume on budget recovery, optional driving)

- Status: Accepted
- Date: 2026-12-20
- Milestone: M2 main body part ten (following ADR-0021/0024)

## Background

ADR-0024 already automatically sets missions with exhausted budgets to `blocked(reason,details)`, but there is no scheduler to automatically resume them after quota recovery; orphan recovery and MissionDriver advancement also require the caller to invoke them separately. This ADR adds an explicit scheduler `MissionSupervisor` that combines "recover leases → automatic resume on budget recovery → optional task driving" into a repeatable tick.

## Implementation (`src/mission/supervisor.js`, exported from `src/index.js`)

### Construction

`new MissionSupervisor({runtime, coordinator?, driver?, clock?, maxSteps?=200})`
- `coordinator` defaults to `runtime.budgetCoordinator`; `ledger` is taken from `coordinator.ledger`;
- `driver` defaults to `new MissionDriver({runtime, clock})`;
- `clock` defaults to `runtime.clock`; does not modify runtime.

### `budgetRecovered(mission)`

Returns a boolean, only when:
1. the mission status is `blocked` and `blockedReason` is `budget-exhausted` or `evaluator-budget-exhausted`;
2. `blockedDetails` contains non-empty string `scopeAccountId` and `bucket`;
3. the supervisor has a ledger, and the account for that `scopeAccountId` exists;
4. the ledger's limit for that account's `bucket` is undefined (unlimited) or `remaining[bucket] > 0`.
Non-budget blocks (needs-human/policy-denied, etc.), malformed details, no ledger, unknown accounts, and no headroom all return false.

### `tick({worker?, evaluator?, maxSteps?, now?})` (async)

1. `runtime.recoverOrphans({now})`: reclaims all expired active attempts (old workers are fenced, mission/task states are handled per ADR-0016/0021); records `recovered` and `recoveredAttemptIds`;
2. iterates over `runtime.listMissions()`:
   - if the mission is `blocked` and `budgetRecovered(mission)` is true: calls `runtime.resumeMission(mission.id,{expectedRevision:mission.revision,at:now})` (normal CAS), adds to `resumed`; exceptions from resume are recorded in `errors` and that mission is skipped;
   - if both `worker` and `evaluator` are passed, and the mission is currently `running`: calls `driver.runUntilIdle(mission.id,{worker,evaluator,maxSteps})`, adds `{missionId,status,steps,workerRuns,evaluations}` to `driven`; driver exceptions are recorded in `errors` and it continues to the next mission;
3. returns `{recovered,recoveredAttemptIds,resumed,driven,errors,at}`.

- **Does not automatically**: raise budget limits, unblock non-budget blocks, retry failed/completed/cancelled, or bypass CAS. Budget top-ups still require manual action or workflow `limits`/`resume`.
- Multi-mission isolation: a driver error or permanent failure in one mission does not affect other missions; `errors` only records supervisor-level exceptions (resume failures / unhandled exceptions thrown by the driver).

### `start({intervalMs?,worker?,evaluator?,maxSteps?})` / `stop()`

- `start` returns true on the first call and periodically calls `tick` via `setInterval`; calling start again while already running returns false; the timer uses `unref()` and does not prevent Node from exiting; `stop` clears the timer and returns whether it was stopped.
- Currently **the plugin does not automatically start the supervisor timer**: the caller (tests / future Mission Runtime plugin assembly / external daemon) must explicitly call `tick()` or `start()`. `start` does not enforce mutual exclusion for overlapping ticks; for long-running driving, the caller should choose a sufficiently large interval or call tick directly.

### Incidental fix: MissionDriver.recordEvaluation passes missionId

When MissionDriver called `runtime.recordEvaluation(ready.id, ...)` on both the normal and evaluator-error paths, it previously did not pass `missionId`; when two missions contain the same task id (e.g., both are `a`), the second task would resolve to the first mission's task, causing `INVALID_STATE`. Now both paths pass `missionId`, so multiple missions with the same task id can be evaluated independently (covered by the supervisor multi-mission fixture).

## Evidence

- `tests/mission-supervisor.test.js` (4/4):
  1. A budget block does not resume while the role bucket is full; after `ledger.setLimits` raises the limit, tick automatically resumes, status becomes running, and blockedReason is cleared; timer start/stop is idempotent;
  2. needs-human, malformed budget block, and cancelled do not resume;
  3. an expired lease is recovered, then driven to completion via FunctionWorker/Evaluator (old attempt orphaned, new attempt settled/epoch 2, task attemptCount 2);
  4. two missions with the same task id: m-fail permanent error → failed, m-ok → completed, without affecting each other.
- `evals/suites/m2-supervisor.mjs` → `evals/reports/m2-supervisor.{json,md}` (4/4).
- Full repository tests **87/87** (original 83 + 4 from this ADR); other eval suites remain passing.

## Explicitly not implemented / follow-up

- Plugin/DSH host automatic startup of the supervisor timer and multi-instance mutual-exclusion single-writer lock (currently explicit tick/start);
- automatic limit raising / automatic retry policies, manual intervention workflows for failed missions, HITL questions;
- evaluator permission isolation, workflow tool authorization policies, artifact reference pinning/automatic GC, parallel DAG, merge queue, ACP/CLI/container adapters, real DSH host + real provider end-to-end.
