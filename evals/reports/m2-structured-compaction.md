# Cairnline eval report — m2-structured-compaction

- version: 0.1.0
- fixtures: 4 (passed 4, failed 0)
- duration: 28 ms

| Fixture | Baseline | Cairnline | Result |
|---|---|---|---|
| structured-compaction-sections-evidence — Digest renders structured sections, machine facts, unique evidence refs and verbatim tail deterministically | raw transcript only; no structured handoff/machine facts/evidence index | headings=true; facts=true; refs=sha256:aaa,sha256:bbb,sha256:ccc; deterministic=true; tokens=199 | PASS |
| structured-compaction-token-budget — maxTokens omits optional narrative sections while mandatory facts, evidence refs and verbatim tail survive | summary grows unbounded or drops evidence/tail when over budget | tokensAfter=92/140; saved=1585; included=goal,mission,constraints,machineFacts,evidenceRefs,tail; omitted=files,nextSteps; tailKept=true | PASS |
| structured-compaction-keep-tail — keepTail retains only newest whole messages verbatim; keepTail=0 omits tail section | whole history is summarized or tail is truncated arbitrarily | keep2="user: three \| assistant: four"; keep0Tail=0 | PASS |
| structured-compaction-runtime-state — buildMissionCompaction gathers runtime tasks/attempts/evaluations/evidence without mutating mission revision | compaction has no view of durable mission state or evidence refs | completed=true; evidence=sha256:feed; tail="user: latest note"; revisionStable=true | PASS |
