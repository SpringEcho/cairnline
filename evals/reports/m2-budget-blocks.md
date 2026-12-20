# Cairnline eval report — m2-budget-blocks

- version: 0.1.0
- fixtures: 4 (passed 4, failed 0)
- duration: 452 ms

| Fixture | Baseline | Cairnline | Result |
|---|---|---|---|
| runtime-block-persist-resume — MissionRuntime blockMissionForBudget persists blocked reason/details, ignores terminal missions, resume clears block | budget denial only throws; mission stays running with no blocked reason | blocked=blocked/evaluator-budget-exhausted; persisted=true; resumed=running; terminalNoop=true | PASS |
| plugin-evaluator-exhaustion-blocks — enforce mode: evaluation-role LLM reservation denial blocks mission with evaluator-budget-exhausted and still throws CAIRNLINE_BUDGET_EXHAUSTED | evaluation overrun only fails the LLM call; mission keeps running | threw=CAIRNLINE_BUDGET_EXHAUSTED; status=blocked; blockedReason=evaluator-budget-exhausted; scope=mission:m-eval:evaluation | PASS |
| plugin-execution-exhaustion-blocks — enforce mode: execution-role LLM reservation denial blocks mission with budget-exhausted | execution overrun only fails the LLM call; mission keeps running | threw=CAIRNLINE_BUDGET_EXHAUSTED; status=blocked; blockedReason=budget-exhausted; scope=mission:m-exec:execution | PASS |
| plugin-advisory-overlimit-no-block — advisory mode: over-limit evaluation stream is recorded and mission stays running (no blocked state) | advisory over-limit call throws or mission blocked | chunks=usage; status=running; blockedReasonPresent=false | PASS |
