# Cairnline eval report — m2-evaluator-isolation

- version: 0.1.0
- fixtures: 4 (passed 4, failed 0)
- duration: 175 ms

| Fixture | Baseline | Cairnline | Result |
|---|---|---|---|
| eval-iso-policy-defaults — deniedToolsForAgent returns default/custom deny list only for evaluation-bound sessions under enabled authorization | evaluation sessions can write/execute arbitrary tools | evalDenied=write,edit,apply_patch,pwsh,bash,cua_run_code,cairnline_mission; exec/op/guest denied counts=0/0/0; custom=write; empty=0; disabled=0 | PASS |
| eval-iso-bind-refresh — Binding a session as evaluation triggers exposure.refreshAll and immediately denies write/pwsh/cairnline_mission while read remains | evaluation binding does not change visible tools | initialClean=true; evalFilters=1; deny=cairnline_mission,pwsh,write; readAllowed=true | PASS |
| eval-iso-execution-operator-unaffected — Binding evaluation then execution: operator and execution sessions keep full tools; evaluation restriction stays stable | role bindings leak restrictions to operator/execution or change evaluation deny set | opFilters=0; execFilters=0; evalFilters=1; stable=true | PASS |
| eval-iso-disabled-permissive — With mission.authorization disabled, evaluation-bound session has no role deny restriction | disabled authorization still denies tools | evalFilters=0 | PASS |
