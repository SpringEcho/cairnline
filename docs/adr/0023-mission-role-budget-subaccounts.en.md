> [中文](0023-mission-role-budget-subaccounts.md) | English

# ADR-0023: Mission Execution/Evaluation Role Sub-Account Budget Protection (opt-in)

- Status: Accepted
- Date: 2026-12-20
- Milestone: M2 main body part 8 (completing the evaluation budget separation of ADR-0005)

## Background

ADR-0005 requires protective sub-accounts for execution (default 85%) and evaluation (default 15%) within the mission total budget, so that the evaluation budget cannot be misappropriated by the execution side; previously ADR-0014/0015 only implemented the mission total parent account and session/aux roll-up, with all sessions attached directly under mission total, so execution and evaluation shared the same quota. This ADR adds opt-in role sub-accounts while keeping the existing default behavior unchanged.

## Decision and Implementation

### 1. Configuration (opt-in)

- `budget.roleBudgets = { enabled: false, executionShare: 0.85, evaluationShare: 0.15 }` (`src/config.js` defaults to **disabled** to avoid breaking existing test/deployment behavior).
- The plugin `apply` passes `enabled/executionShare/evaluationShare` to `MissionBudgetCoordinator`.
- Only when `enabled: true` and the mission explicitly provides `limits` are the sub-accounts assigned the split limits; mission total remains the parent envelope and final upper bound.

### 2. Role Sub-Accounts (`src/runtime/mission-budget.js`)

- `createMission(missionId, {limits})` when `roleBudgets` is enabled:
  - Splits using `splitLimits(limits, {execution: executionShare, evaluation: evaluationShare})` (consistent with the existing `splitLimits` in ADR-0005: execution rounds down, evaluation takes the remainder);
  - Creates/updates `mission:<id>:execution` and `mission:<id>:evaluation`, with `parentId = mission:<id>:total`, and limits set to the split execution/evaluation respectively;
  - Persists `roleBudgets:true` and `roleAccounts:{execution,evaluation}` to `missions.json`; when the coordinator is reloaded, even if roleBudgets is not passed again, sessions continue to be bound by role according to the record.
- `bindSession(missionId, sessionId, {role})`: when role is `execution` or `evaluation` and the mission has role sub-accounts enabled, the parent account of `session:<id>` is the corresponding role sub-account; for other roles or when not enabled, it still attaches directly to mission total (backward compatible).
- Role sub-accounts inherit the mission total upper bound: any request is checked along the ancestor chain, so even if execution uses up its own 85%, it cannot misappropriate evaluation's 15%, and the combined total is still bounded by mission total.
- The return value of `MissionBudgetCoordinator.createMission` adds `roleAccounts` (null when not enabled).

### 3. Runtime / Plugin Wiring

- `MissionRuntime.createMission({id,goal,limits})`: passes `limits` to the coordinator (previously not passed), so that role sub-accounts can be correctly established when workflow `create` carries limits.
- `MissionRuntime.recordEvaluation(..., evaluatorSessionId)`: before writing task.verifying/evaluation.recorded, if `evaluatorSessionId` is passed and a budgetCoordinator exists, calls `bindRoleSession(mission.id, evaluatorSessionId, 'evaluation')`.
- `MissionRuntime.bindRoleSession(missionId, sessionId, role='evaluation')`: explicitly binds a session to a role.
- `DshSubagentEvaluator`: after `startActivation`, if the caller passes `runtime` and `missionId`, automatically binds `activation.childId` via `runtime.bindRoleSession(..., 'evaluation')`; the worker adapter still binds the execution attempt.
- `cairnline_workflow`: `create` accepts `limits`; `evaluate` accepts an optional `evaluatorSessionId` and passes it to `recordEvaluation`.

### 4. Enforcement Semantics and Compatibility

- Role sub-account limits, like other ledger limits, **are only intercepted when the caller reserves in enforce mode**; the plugin default `budget.mode: advisory` still only records without blocking. To make the role boundary truly hard-stop, `budget.mode: enforce` and explicit mission limits are required.
- Default `roleBudgets.enabled=false`: when not enabled, no execution/evaluation sub-accounts are created, sessions still attach directly to `mission:<id>:total`, and existing tests and live behavior are unchanged (all existing binding tests pass).

## Evidence

- `tests/mission-role-budgets.test.js` (3/3):
  1. 850/170 and 150/30 split, execution exceeding 851 is rejected by its own sub-account, after execution uses up 850 evaluation still has the full 150, mission total sums to 1000 and rejects once exhausted;
  2. Default disabled creates no sub-accounts; enabled record is persisted, and after reloading the coordinator the evaluation session is still bound to the evaluation sub-account;
  3. MissionRuntime passes limits, claim worker session attaches to execution, `recordEvaluation`'s `evaluatorSessionId` attaches to evaluation, task completes.
- `evals/suites/m2-role-budgets.mjs` → `evals/reports/m2-role-budgets.{json,md}` (4/4, including FakeCtx plugin case: workflow create limits → ledger has execution 850/170, evaluation 150/30, claim session parent account execution).
- Full repository tests **79/79** (original 76 + 3 from this ADR); other eval suites remain passing.

## Explicitly Not Implemented / Follow-up

- The scheduler action to automatically set the mission to `blocked(evaluator-budget-exhausted)` when the evaluation budget is exhausted is not yet implemented (currently handled by ledger reservation rejection + caller handling); the role sub-account's `wallMs` is still display-only;
- Evaluator permission isolation/read-only capability constraints, workflow tool authorization policy, artifact reference pinning/automatic GC, background auto-scheduling, parallel DAG, merge queue, HITL, and real DSH host + real provider end-to-end remain follow-up work.
