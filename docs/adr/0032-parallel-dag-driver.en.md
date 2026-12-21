> [中文](0032-parallel-dag-driver.md) | English

# ADR-0032: Parallel DAG MissionDriver (M3 First Slice)

- Status: Accepted
- Date: 2026-12-20
- Milestone: M3 in progress (`0.3.0-alpha.0`; M2 was closed at `0.2.0-alpha.0` within its declared scope)

## Background

MissionRuntime already supports task dependencies (`deps`, cycle/unknown dependency validation, `_refreshReadyTasks`), but `MissionDriver.runUntilIdle` runs only one ready task at a time, so it cannot verify the M3 exit criterion of "N workers executing in parallel." This ADR adds bounded-concurrency `runParallel`.

## Implementation (`src/mission/driver.js`)

- `MissionDriver.runParallel(missionId, {worker, evaluator, concurrency=4, maxSteps=200})` (async):
  - Reuses MissionRuntime's dependency gating: only claims tasks with `status === 'ready'` (ready only when all dependencies are done); after a pipeline completes/fails, rescans for ready tasks and automatically unlocks downstream tasks.
  - Each pipeline follows the same authoritative flow as the serial version: `claimTask` (epoch/lease) → `worker.run` → `submitAttempt` → `evaluator.evaluate` → `recordEvaluation`; does not bypass the runtime state machine.
  - Bounded concurrency: at most `concurrency` active pipelines; each completion is immediately backfilled; `maxConcurrent` is the observed peak.
  - Each task gets an independent `sessionId`: `worker.sessionId` may be a function (receiving `{missionId, task, runtime}`) or a static value; parallel scenarios typically use a function to return an independent session per task; `worker.workerIdFor` optionally assigns a workerId per task (defaults to `worker.id`).
  - Worker throws: `classification === 'permanent'` → failAttempt retryable=false; otherwise retryable=true (retry with incremented epoch); failure/retry does not cancel sibling pipelines; errors inside a single pipeline are caught and recorded in `trace`/`driverErrors`, without rejecting the entire `runParallel`.
  - Evaluator throws → recorded as a fail evaluation and handled per retry rules (consistent with serial).
  - `maxSteps` limits the number of claims issued; once reached, waits for in-flight pipelines to finish, returns `maxStepsReached`, and unstarted ready tasks remain ready.
  - Returns `{missionId,status,steps,workerRuns,evaluations,retries,workerErrors,evaluatorErrors,driverErrors,maxConcurrent,concurrency,maxStepsReached,mission,trace}`.
- `MissionSupervisor.tick` still uses the serial `driver.runUntilIdle`; per-mission concurrent driving / integration with the supervisor is follow-up work.

## Evidence

- `tests/parallel-driver.test.js` (4/4):
  1. Diamond DAG (a→b,c→d) with concurrency=2: b/c overlap in time, d starts after both parent tasks complete, `maxConcurrent=2`, 4 attempts settled with independent sessions;
  2. 6 independent tasks with concurrency=2: observed worker overlap peak=2, all complete;
  3. Retryable failure: flaky fails on the 1st attempt (failed epoch1) then succeeds on the 2nd epoch (settled epoch2), sibling steady task done, mission completed;
  4. Permanent failure resolves to mission failed (workerErrors=1, driverErrors=0); with maxSteps=1 only 1 task is claimed, 3 remain ready, `maxStepsReached=true`.
- `evals/suites/m3-parallel-driver.mjs` → `evals/reports/m3-parallel-driver.{json,md}` (4/4).
- Full repository tests **110/110** (original 106 + 4 from this ADR); other eval suites remain passing.

## Explicitly Not Implemented / Follow-up M3 Slices

- Per-worker isolated workspaces (worktree/container) are not yet wired into `runParallel`; all pipelines currently share the runtime working-directory semantics, and worktree isolation + merge queue/conflict tasks are still needed;
- Task board state is currently runtime-internal task state; cross-process persistent task board leases/fencing have attempt-level foundations, but multi-Host scheduling/single-writer locks are not implemented;
- Local small-model embedding + external API, and the first batch of non-DSH worker adapters (ACP/CLI/container) are not implemented;
- M3 exit criteria—container backend delivered self-contained with the install directory, N workers with independent workspaces repairing fixtures in parallel, resolvable conflicts, and end-to-end acceptance of stale workers being rejected—remain to be completed.
