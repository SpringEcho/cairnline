# Cairnline eval report — m2-effects-driver

- version: 0.1.0
- fixtures: 4 (passed 4, failed 0)
- duration: 87 ms

| Fixture | Baseline | Cairnline | Result |
|---|---|---|---|
| effect-idempotency-and-unknown — runToolEffect records intent-first, never re-executes a committed idempotency key, records known failure and refuses unknown retry | at-least-once / no intent record; duplicate side effects after retry | executions=1; committed=eff_8445fe4c992f45c6992f; replayReused=true; knownFailure=true; unknownRefused=true | PASS |
| effect-orphan-reconciliation — Orphaned attempt: non-idempotent pending intents become unknown, idempotent stay retryable, committed untouched, persisted in shared JSONL | pending effects lost or blindly retried after crash | recovered=1; pay=unknown; fetch=intent; write=committed; retryable task=ready | PASS |
| driver-dag-effects-retry — MissionDriver runs ready DAG, commits worker effects, retries one failed verification, completes mission | no driver or effect accounting across worker attempts | status=completed; steps=3; evaluations=3; retries=1; committedEffects=3 | PASS |
| driver-retry-policies — MissionDriver retries transient worker errors and evaluator exceptions; permanent worker error fails task/mission | retry storm or permanent failure ignored | transient/evaluator run: status=completed steps=4 retries=2 workerErrors=1 evaluatorErrors=1; permanent run: status=failed calls=1 | PASS |
