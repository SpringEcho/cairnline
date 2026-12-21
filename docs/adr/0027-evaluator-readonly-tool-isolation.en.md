> [中文](0027-evaluator-readonly-tool-isolation.md) | English

# ADR-0027: Evaluator Read-Only Tool Isolation (role-based deny set + dynamic refresh)

- Status: Accepted
- Date: 2026-12-20
- Milestone: M2 main body part twelve (following ADR-0026)

## Background

ADR-0026 restricted the actions of `cairnline_workflow`, but the session bound to evaluation can still call other visible tools such as `write`/`pwsh`/`cua_run_code`, which can modify the workspace or execute side effects; meanwhile, once an operator is bound to evaluation, the tool restriction needs to take effect immediately and cannot wait for the next `tools/change`.

## Implementation

### 1. Configuration

`mission.authorization` adds `evaluationDeniedTools`, default:
`['write','edit','apply_patch','pwsh','bash','cua_run_code','cairnline_mission']`
- Only takes effect when `mission.authorization.enabled: true`;
- Can be customized/replaced; an explicit `[]` means no tools are denied (the workflow action ACL is still retained).

### 2. Role deny resolution (`src/mission/workflow-authorization.js`)

- `DEFAULT_EVALUATOR_DENIED_TOOLS` constant;
- `deniedToolsForAgent({agent, config, coordinator})`:
  - authorization not enabled → `[]`;
  - Uses `workflowCallerRole({exec:{agent}, coordinator, authorization})` to determine the role;
  - Only `evaluation` returns the deny list (configured value or default value, deduplicated); operator/execution/guest/unbound → `[]`.

### 3. DshToolExposure (`src/runtime/dsh-tool-exposure.js`)

- Constructor option `extraDenyForAgent?: (agent) => string[]`;
- In `apply`: `roleDeny` (from `extraDenyForAgent`) is preferentially layered onto the normal deny-list:
  - Normal rules remain: only hide observed non-core non-own tools (core/own are still exempt);
  - **Role deny can override core and Cairnline own tools** (e.g. `cairnline_mission`), so an evaluation session will have write/execution/budget-management tools hidden even with full core permissions;
  - When the signature is unchanged, `restrict()` is not repeated; after the role binding changes, the deny is recomputed and the restriction is replaced (the DSH restriction intersection semantics are handled by disposing the old restriction).
- The plugin `apply` passes `extraDenyForAgent: agent => deniedToolsForAgent({agent, config, coordinator: missionCoordinator})`.

### 4. Dynamic refresh

- `MissionBudgetCoordinator` adds an optional `onChange` callback; `bindSession` calls it after saving the binding (exceptions are isolated and do not affect binding success).
- After constructing exposure, the plugin sets `missionCoordinator.onChange = () => exposure.refreshAll()`.
- Effect: after `cairnline_mission bind` / `cairnline_workflow claim` binds a session as evaluation/execution, `DshToolExposure.refreshAll()` immediately recomputes the deny set for each attached agent and applies the new restriction, without waiting for `tools/change`.
- When `authorization.enabled=false`, `deniedToolsForAgent` returns `[]`, and behavior is completely unchanged.

## Evidence

- `tests/evaluator-isolation.test.js` (3/3):
  1. Unit: when enabled, eval gets the default/custom deny list, while exec/operator/guest are empty; an empty list denies nothing; disabled denies nothing; a missing key uses the default list;
  2. Plugin: register read/write/pwsh + coreTools; initially all three agents have filters=0; after operator create + bind eval-1 evaluation, `onChange` immediately adds a restriction to the eval agent, with deny containing write/pwsh/cairnline_mission and not containing read/cairnline_workflow; operator and unbound exec have no restriction; after binding exec execution, the eval deny signature is stable and exec still has no restriction;
  3. When disabled, after evaluation binding the eval agent has no restriction.
- `evals/suites/m2-evaluator-isolation.mjs` → `evals/reports/m2-evaluator-isolation.{json,md}` (4/4).
- Full repository tests **93/93** (original 90 + 3 from this ADR); other eval suites remain passing.

## Explicitly not implemented / follow-up

- This is a deny-list at the DSH visible-tool layer, not an OS/container-level read-only sandbox; if the evaluator runs through an external backend/subprocess, it is still constrained by future container/backend policies; `bash`/`edit` etc. only enter deny when registered in DSH (unregistered tools do not appear in the visible set);
- Only applies to the `evaluation` role; execution can still write/execute (expected);
- Artifact reference pinning/automatic GC, parallel DAG, merge queue, HITL, ACP/CLI/container adapter, real DSH host + real provider end-to-end.
