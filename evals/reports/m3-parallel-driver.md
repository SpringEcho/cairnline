# Cairnline eval report — m3-parallel-driver

- version: 0.1.0
- fixtures: 4 (passed 4, failed 0)
- duration: 260 ms

| Fixture | Baseline | Cairnline | Result |
|---|---|---|---|
| parallel-diamond-dag — runParallel runs a diamond DAG with bounded concurrency; children overlap and join waits for both parents | serial driver runs one ready task at a time; no concurrent pipelines | status=completed; steps=4; maxConcurrent=2; b/cOverlap=true; joinAfterBoth=true | PASS |
| parallel-concurrency-cap — runParallel caps active pipelines at concurrency across six independent tasks and completes all | unbounded fan-out or serial only | status=completed; steps=6; maxConcurrent=2; observedPeak=2 | PASS |
| parallel-retry-isolation — Retryable worker failure retries in new epoch while sibling pipeline continues and mission completes | failure aborts whole batch or loses sibling progress | status=completed; retries=1; flakyEpochs=1:failed,2:settled; steady=done | PASS |
| parallel-permanent-and-maxsteps — Permanent failure resolves without rejecting driver; maxSteps bounds launches leaving remaining tasks ready | driver rejects on permanent failure or ignores maxSteps under concurrency | permanent=failed/1/0; cappedSteps=1; cappedStatus=running; maxStepsReached=true | PASS |
