# Cairnline eval report — m3-merge-persistence

- version: 0.1.0
- fixtures: 3 (passed 3, failed 0)
- duration: 15117 ms

| Fixture | Baseline | Cairnline | Result |
|---|---|---|---|
| merge-queue-persist-resume — MergeQueue persists queue/integrated/history; reopened queue resumes remaining items | in-memory queue loses pending items on restart | queueFile=true; first=merged; resumed=merged; integrated=2 | PASS |
| merge-conflict-survives-restart — Conflicted item stays persisted at queue head across reopen and resolves after restart | conflict or queue state lost on process restart | first=conflict; persistedHead=true; retry=merged; integrated=2 | PASS |
| parallel-driver-auto-merge — runParallel auto-enqueues passing worker branch outputs and drains merge queue into integration branch | merged branches never reach integration branch automatically | status=completed; mergeResults=merged,merged; pending=0; integrated=2 | PASS |
