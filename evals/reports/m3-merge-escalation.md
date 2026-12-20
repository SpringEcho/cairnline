# Cairnline eval report — m3-merge-escalation

- version: 0.1.0
- fixtures: 3 (passed 3, failed 0)
- duration: 13078 ms

| Fixture | Baseline | Cairnline | Result |
|---|---|---|---|
| escalation-open-persisted — Unresolved conflict opens persisted HITL escalation with item/files/taskId | conflicts only return an error; nothing durable for humans to act on | escalation=esc:two; status=open; conflicts=line.txt; persisted=true | PASS |
| escalation-resolved-by-resolver — Resolver-completed merge marks escalation resolved with resolver/resolvedAt and persists it | resolved conflict leaves escalation open forever | merge=merged; escalation=resolved by=resolver; persisted=resolved | PASS |
| escalation-manual-and-clean — Manual resolveEscalation records human/note/time; clean merge creates no escalation | no manual HITL resolution audit or false escalation on clean merge | manual=resolved/alice/12345; repeat=null; cleanEscalations=0 | PASS |
