# Cairnline eval report — g3-recovery

- version: 0.1.0
- fixtures: 3 (passed 3, failed 0)
- duration: 142 ms

| Fixture | Baseline | Cairnline | Result |
|---|---|---|---|
| g3-recovery-orphan-reservation — Crash after budget.reserved: orphan reservation survives restart and can be released | crash after reserve would leak 60 tokens of in-memory reserved budget | restart restored reserved=60; pre-release reserve denied; after release reserved=0; retry ok | PASS |
| g3-recovery-settled-usage — Crash after budget.settled: actual usage survives restart without double count | in-memory settled usage would be lost on crash | reopened settled tokensIn/tokensOut=80/25; reserved=0/0; second replay=80/25 | PASS |
| g3-recovery-mission-aux-orphans — Crash with mission/session/aux orphan reservations: rollup restored and mission cap re-enforced | mission rollup and orphan reservations lost or not re-enforced after crash | restart mission reserved=130; pre-release reserve denied at mission:m-crash:total; after release reserved=0; retry ok | PASS |
