> [中文](0017-effect-ledger-and-mission-driver.md) | English

# ADR-0017: Effect Ledger and MissionDriver (Pluggable worker/evaluator nodes)

- Status: Accepted
- Date: 2026-12-20
- Milestone: M2 main body second slice (following ADR-0016 MissionRuntime)

## Background

ADR-0016 delivered the event-sourced Mission/Task/Attempt state machine, but there is still no side-effect ledger, nor an orchestration loop that drives ready tasks through execution/evaluation; workers/evaluators can only be invoked manually via API from outside. This ADR delivers the second slice: the Effect Ledger and a MissionDriver with pluggable adapters, providing a stable interface for subsequent real DSH subagent/ACP/CLI worker adapters.

## 1. Effect Ledger (`src/mission/effect-ledger.js`)

- Event-sourced (`JsonlLog`/file, or the same JSONL log shared with MissionRuntime); state is replayable.
- Events: `effect.intent`, `effect.committed`, `effect.failed`, `effect.unknown`, `effect.compensated`.
- Effect record: `id, missionId, taskId, attemptId, tool, argsDigest, sideEffect(none|idempotent|non-idempotent), idempotencyKey, status(intent|committed|failed|unknown|compensated), externalRef, resultDigest, reason, createdAt, updatedAt`.
- **API**: `beginIntent(...)` (written before the side effect; default idempotency key = `attemptId:tool:toolCallId`, otherwise use argsDigest hash; the same key returns the existing record with `replayed:true`); `commit(...)` (intent or unknown → committed, records externalRef/resultDigest; idempotent return if already committed); `fail(...)` (intent → failed, known failure); `markUnknown(...)` (intent/failed → unknown); `compensate(...)` (unknown/failed/committed → compensated); `handleOrphanedAttempt(attemptId,{at})`; `list(filter)`.
- **`runToolEffect(ledger, meta, execute, describe)`**: first writes intent, then executes the body; on success commits (default resultDigest is the sha256 of the result's `stableStringify`; `describe` can supply externalRef/resultDigest); if the body throws, writes failed and rethrows; if the same idempotency key is already committed, **does not re-execute** (returns `replayed:true,result:undefined`); if already unknown, throws `EFFECT_UNKNOWN`, **refusing automatic retry**. No exactly-once guarantee is made.
- **Orphan reconciliation**: when MissionRuntime's `recoverOrphans` reclaims timed-out attempts, it calls `handleOrphanedAttempt`: among pending intents, `idempotent`/`none` remain intent and are retryable; `non-idempotent` is marked `unknown` (no automatic retry, awaiting manual/verifier action or compensation); already committed entries are unchanged. The result summary is returned with `recoverOrphans` and written to the same log, so Effect state is replayable after restart.
- **Integration with MissionRuntime**: `MissionRuntime` by default creates and holds `this.effects` (sharing the same log); a custom `effectLedger` can be passed in; adds `failAttempt(attemptId,{epoch,reason,retryable})` to handle worker's own failures (transient retries within maxAttempts, permanent failure terminates the task/mission).

## 2. MissionDriver (`src/mission/driver.js`)

- **Pluggable interfaces**:
  - `FunctionWorkerAdapter({id, sessionId?, run(input)})`: `run({missionId,task,attempt,runtime,effects})` returns `{output, checkpoint?, handoff?}` or throws (`error.classification='permanent'` is a permanent failure, others are treated as retryable).
  - `FunctionEvaluator({id, evaluate(input)})`: returns `{verdict:'pass'|'fail', evidence?, reason?}`.
  - Subsequent real DSH subagent / ACP / CLI workers only need to implement the same small interface; this slice only delivers deterministic in-process adapters and does not pretend to be a real DSH worker.
- **`MissionDriver.runUntilIdle(missionId,{worker,evaluator,maxSteps=200})`**:
  1. Loops only while the mission is `running`; takes the first `ready` task;
  2. `runtime.claimTask` (when `worker.sessionId` is a function/string, binds the execution session to the mission budget envelope);
  3. Calls `worker.run`: on throw, `runtime.failAttempt` (retryable/permanent), records trace and continues;
  4. On success, `runtime.submitAttempt`, calls `evaluator.evaluate`; an evaluator throw is recorded as an evaluation with `verdict:'fail'` (retried within maxAttempts), errors are not swallowed;
  5. `runtime.recordEvaluation` persists the evaluation; pass/fail/retry/completion is decided by the MissionRuntime state machine;
  6. Returns statistics when leaving running, when there are no ready tasks, or when maxSteps is reached: `{status,steps,workerRuns,evaluations,retries,workerErrors,evaluatorErrors,maxStepsReached,mission,trace}`.
- `MissionDriver` does not bypass MissionRuntime's CAS/epoch/evidence validation; trace is diagnostic only, not the source of truth.

## 3. Evidence

- `tests/effects-driver.test.js` (6/6): EffectLedger five states and idempotent replay/failure/compensation/illegal transitions; standalone file persistence reload; `runToolEffect` does not re-execute committed, writes failed on failure, refuses retry on unknown; orphan reconciliation (non-idempotent unknown / idempotent intent / committed unchanged) and shared log reload; MissionDriver executes DAG + verification failure retry + 3 committed effects; worker transient/evaluator exception retry, worker permanent directly failed.
- `evals/suites/m2-effects-driver.mjs` → `evals/reports/m2-effects-driver.{json,md}` (4/4).
- Full repository tests 60/60 (original 54 + 6 from this ADR); other M2 suites remain passing.

## 4. Explicitly Not Implemented / Follow-up

- **Real DSH worker/evaluator adapters** (subagent/ACP/CLI/container) are not yet integrated; currently only the in-process `FunctionWorkerAdapter`/`FunctionEvaluator` adapters exist.
- **Automatic tool interception**: DSH tool calls are not yet automatically mapped to the EffectLedger; workers/tool bodies must explicitly call `runToolEffect` (or be uniformly wrapped by adapters in the future).
- Independent evaluation sub-account automatic budget protection, evaluator model invocation, artifact/checkpoint hash reachability verification, handoff content context reconstruction, automatic scheduling loop (the driver is an explicit foreground driver), parallel DAG, merge queue, container isolation, and HITL are all left to subsequent slices.
- Still no exactly-once guarantee; only traceable, decidable, compensable side-effect records are provided.
