# Cairnline eval report — m3-merge-lock

- version: 0.1.0
- fixtures: 4 (passed 4, failed 0)
- duration: 8691 ms

| Fixture | Baseline | Cairnline | Result |
|---|---|---|---|
| merge-lock-stale-released — Stale lock is cleaned up and lock is released after enqueue | crash leaves lock forever or lock not released after write | pending=1; lockExistsAfter=false; queueFile=true | PASS |
| merge-lock-busy-queue-locked — Fresh lock makes enqueue fail QUEUE_LOCKED instead of racing; release allows enqueue | concurrent writers silently overwrite queue state | busyCode=QUEUE_LOCKED; pendingAfterRelease=1 | PASS |
| merge-lock-reload-under-lock — Two stale queue instances enqueue under lock without losing each other entries | second stale instance overwrites first instance enqueue | queueIds=one,two | PASS |
| merge-lock-processnext-waits — processNext waits for held lock, reloads and merges after release | processNext races or fails while another writer holds lock | result=merged; integrated=1; lockExistsAfter=false | PASS |
