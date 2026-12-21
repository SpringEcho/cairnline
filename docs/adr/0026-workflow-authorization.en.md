> [中文](0026-workflow-authorization.md) | English

# ADR-0026: cairnline_workflow Tool Authorization Policy (Role-based action ACL, opt-in)

- Status: Accepted
- Date: 2026-12-20
- Milestone: M2 main body part eleven (following ADR-0022/0023)

## Background

`cairnline_workflow` exposes sensitive actions such as create/plan/arm/start/claim/submit/evaluate/cancel/resume/recover, but previously any session able to call this tool could execute all actions: execution workers could evaluate themselves, evaluation sessions could cancel missions, and ordinary unbound sessions could create/cancel tasks. ADR-0023 already binds execution/evaluation sessions to mission roles; this ADR leverages that with a minimally structured action ACL; it does not introduce user/OS-level authentication.

## Configuration

`config.mission.authorization = { enabled: false, operatorSessions: [], allowedRoles: {} }` (`src/config.js` defaults to **disabled**, keeping existing single-operator tests/behavior unchanged).

- When `enabled: true`, checks are enabled;
- `operatorSessions`: list of unbound session ids treated as operator;
  - When empty/omitted: any unbound session is treated as operator (single-operator compatibility mode); sessions already bound to execution/evaluation keep their bound role;
  - When non-empty: only unbound sessions in the list are operator; all other unbound sessions are guest;
- `allowedRoles`: optional per-action override, e.g. `{ evaluate: ['operator','execution'] }`; when unspecified, the default table is used.

## Role Resolution (`src/mission/workflow-authorization.js`)

- `workflowCallerRole({exec, coordinator, authorization})`:
  1. No `exec.agent.session.id` → `guest`;
  2. `coordinator.roleForSession(sessionId)` returns `execution` or `evaluation` → that role (binding comes from `missions.json`, consistent with ADR-0022/0023);
  3. Otherwise, if `operatorSessions` is non-empty: in the list → `operator`, else `guest`; if empty → `operator`.
- **Note**: if the operator uses their own session to execute `claim` (the default sessionId is the calling session), it will be bound to the execution role, and that session will thereafter be checked with execution permissions (cannot cancel/evaluate, etc.). When separate roles are needed, the operator should pass an independent worker `sessionId`, or customize via `allowedRoles`/evaluate via an independent evaluator session.

### Default action→roles

| action | Default allowed roles |
|---|---|
| `create`, `plan`, `arm`, `start`, `resume`, `cancel`, `recover` | `operator` |
| `list`, `status` | `*` (operator/execution/evaluation/guest) |
| `claim`, `submit` | `operator`, `execution` |
| `evaluate` | `operator`, `evaluation` |

## Enforcement Points

- `workflowTool.execute` calls `assertWorkflowAuthorized({action, exec, config, coordinator: missionCoordinator})` after resolving the action and before executing any state operation.
- When not allowed, it throws an `Error` with `.code='CAIRNLINE_WORKFLOW_FORBIDDEN'`, `.role` and `.action` annotating context, and a message containing the allowed roles; it does not touch MissionRuntime/the ledger.
- Disallowed roles cannot create/plan/arm/start/cancel/resume/recover/claim/submit/evaluate; `list/status` are open to everyone.
- When `authorization.enabled=false`, it returns `{allowed:true, role:'unrestricted'}`, fully preserving existing behavior.
- Exports: `authorizeWorkflowAction`, `assertWorkflowAuthorized`, `workflowCallerRole`, `DEFAULT_WORKFLOW_ACTION_ROLES`.

## Evidence

- `tests/workflow-authorization.test.js` (3/3):
  1. Unit: operator/guest/execution/evaluation role resolution, default allow/deny, `allowedRoles` override, disabled permissive, empty `operatorSessions` compatibility;
  2. Plugin + bound sessions: operator create/plan/arm/start/claim (independent worker sessionId); execution session status/submit allowed, evaluate/cancel/create all `CAIRNLINE_WORKFLOW_FORBIDDEN`; evaluation session claim/cancel denied, evaluate allowed and completes mission; guest can only list/status;
  3. With authorization enabled and `operatorSessions:[]`, unbound session can create, while a session bound to evaluation still cannot cancel and can status.
- `evals/suites/m2-workflow-auth.mjs` → `evals/reports/m2-workflow-auth.{json,md}` (4/4).
- Full repository tests **90/90** (original 87 + 3 from this ADR); other eval suites remain passing.

## Explicitly Not Implemented / Follow-up

- Real user/OS identity authentication and role management (operatorSessions is configuration-level trust, not an authentication system);
- Visibility hiding of `cairnline_workflow` (hiding the tool itself), fine-grained action ACLs for other Cairnline/DSH tools (currently still using the policy rule engine's tool/args matching);
- Evaluator read-only capability constraints (evaluation sessions can still call any visible tool; needs to be combined with policy/capability manifests later);
- Artifact reference pinning/automatic GC, parallel DAG, merge queue, HITL, ACP/CLI/container adapters, real DSH host + real provider end-to-end.
