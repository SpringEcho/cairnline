# Cairnline eval report — m2-mission

- version: 0.1.0
- fixtures: 4 (passed 4, failed 0)
- duration: 110 ms

| Fixture | Baseline | Cairnline | Result |
|---|---|---|---|
| mission-lifecycle-dag-retry — Mission DAG: ready tasks, attempt fencing, failed verification retries once, all-pass completes mission | no durable retry/attempt fencing state | mission=completed; tasks=done,done,done; attempts=4; attemptsB epochs 1->2; evaluations=4 | PASS |
| mission-cas-and-evidence — Mission CAS rejects stale revisions; pass evaluation without evidence is rejected without state change | stale writes/pass-without-evidence accepted | CAS rejected=true; evidence rejected=true; revision unchanged=true | PASS |
| mission-crash-recovery-fencing — Crash recovery: reload from JSONL, expire orphan lease, fenced old worker, new epoch completes | lost in-memory state on crash; stale worker accepted | restored active=true; recovered=1; old fenced=true; new epoch=2; reloaded mission=completed | PASS |
| mission-budget-envelope — Mission create opens mission total; claim binds worker session under mission envelope | mission tasks not tied to mission budget envelope | mission total exists=true; worker session parent=mission:m-b:total | PASS |
