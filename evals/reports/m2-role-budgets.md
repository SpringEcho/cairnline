# Cairnline eval report — m2-role-budgets

- version: 0.1.0
- fixtures: 4 (passed 4, failed 0)
- duration: 191 ms

| Fixture | Baseline | Cairnline | Result |
|---|---|---|---|
| role-budget-split-protection — roleBudgets splits mission limits 85/15: execution cannot spend evaluation share, evaluation keeps full subsidy | execution and evaluation share one mission pool; execution can consume evaluation budget | exec cap=850 eval cap=150; exec overrun denied at=mission:m-role:execution; settled mission=1000 | PASS |
| role-budget-optin-persistence — roleBudgets is opt-in; a persisted role-enabled mission still binds by role after coordinator reload | role boundaries lost on reload or enabled globally by accident | plainParent=mission:m-plain:total; reloadedRoleBudget=true; evalParent=mission:m-persist:evaluation | PASS |
| runtime-worker-evaluator-role-binding — MissionRuntime binds claim worker session under execution role and recordEvaluation evaluator session under evaluation role | worker/evaluator sessions both attach flat to mission total | workerParent=mission:m-run:execution; evaluatorParent=mission:m-run:evaluation; mission=completed | PASS |
| plugin-workflow-role-budgets — Plugin config roleBudgets enabled: workflow create with limits opens role sub-accounts and claim binds session under execution role | plugin cannot split mission budget into execution/evaluation child accounts | execLimit=850/170; evalLimit=150/30; sessionParent=mission:m-role-wf:execution | PASS |
