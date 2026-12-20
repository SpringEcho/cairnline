# Cairnline eval report — m2-workflow-auth

- version: 0.1.0
- fixtures: 4 (passed 4, failed 0)
- duration: 220 ms

| Fixture | Baseline | Cairnline | Result |
|---|---|---|---|
| wfa-role-resolution-and-custom — authorizeWorkflowAction resolves operator/execution/evaluation/guest, honors custom allowedRoles and disabled permissive mode | any session can invoke every workflow action | roles=operator/guest/exec/eval; createOp=true createExec=false; evalAllowed=true; claimEvalDenied=true; guestStatus=true guestCreateDenied=true; custom=true; disabledPermissive=true | PASS |
| wfa-operator-lifecycle-and-evaluator — Operator controls lifecycle; execution-bound session submits but cannot evaluate/cancel/create; evaluation-bound session evaluates but cannot claim/cancel | agents can self-evaluate or cancel missions regardless of role | exec status=true, eval/cancel/create forbidden=true/true/true, submitted=true; eval claim/cancel forbidden=true/true, evaluated=true | PASS |
| wfa-guest-restrictions — Unlisted unbound guest session can list/status only; lifecycle mutations are forbidden | any unbound agent is treated as operator | create=CAIRNLINE_WORKFLOW_FORBIDDEN; cancel=CAIRNLINE_WORKFLOW_FORBIDDEN; list="missions=m1:draft:r1"; statusOK=true | PASS |
| wfa-empty-operator-sessions-compat — With enabled authorization and empty operatorSessions, unbound sessions act as operators while bound evaluation sessions stay restricted | enabled auth with no operator list locks everyone or leaves bound roles unrestricted | unboundOperatorCreated=true; boundEvalCancel=CAIRNLINE_WORKFLOW_FORBIDDEN; boundEvalStatus=true | PASS |
