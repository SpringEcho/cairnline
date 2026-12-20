# Cairnline eval report — m3-conflict-task-dispatch

- version: 0.1.0
- fixtures: 2 (passed 2, failed 0)
- duration: 10877 ms

| Fixture | Baseline | Cairnline | Result |
|---|---|---|---|
| dispatch-conflict-task-idempotent — dispatchConflictTask creates one draft mission with bounded pending task, idempotent per item, null for missing | conflict task descriptor never reaches durable mission state | mission=conflict-two; created=true; repeatCreated=false; status=draft; task=conflict-task:two:pending; missing=null | PASS |
| dispatch-conflict-task-cleared-after-resolve — After resolver merges, conflictTaskFor and dispatchConflictTask return null and no mission is created | resolved conflict still spawns duplicate draft missions | taskFor=null; dispatch=null; missions=0 | PASS |
