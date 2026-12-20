// SPDX-License-Identifier: MIT
// M2 workflow action authorization (ADR-0026). Opt-in capability checks for the
// cairnline_workflow tool: execution-bound sessions cannot evaluate/cancel,
// evaluation-bound sessions cannot claim/submit/cancel, and (when
// operatorSessions are configured) unlisted unbound sessions are guests.

export const DEFAULT_WORKFLOW_ACTION_ROLES = Object.freeze({
  create: ['operator'], plan: ['operator'], arm: ['operator'], start: ['operator'], resume: ['operator'],
  cancel: ['operator'], recover: ['operator'],
  list: ['*'], status: ['*'],
  claim: ['operator', 'execution'], submit: ['operator', 'execution'],
  evaluate: ['operator', 'evaluation'],
})

/** @param {{exec:any, coordinator:any, authorization:any}} input */
export function workflowCallerRole({ exec, coordinator, authorization } = {}) {
  const sid = exec?.agent?.session?.id
  if (!sid) return 'guest'
  const sidString = String(sid)
  const boundRole = typeof coordinator?.roleForSession === 'function' ? coordinator.roleForSession(sidString) : null
  if (boundRole === 'execution' || boundRole === 'evaluation') return boundRole
  const operators = Array.isArray(authorization?.operatorSessions) ? authorization.operatorSessions.map(String) : []
  if (operators.length === 0) return 'operator'
  return operators.includes(sidString) ? 'operator' : 'guest'
}

/** @param {{action:string, exec:any, config:any, coordinator:any}} input */
export function authorizeWorkflowAction({ action, exec, config, coordinator } = {}) {
  const authorization = config?.mission?.authorization
  if (!authorization || authorization.enabled !== true) return { allowed: true, role: 'unrestricted', reason: 'authorization disabled' }
  const role = workflowCallerRole({ exec, coordinator, authorization })
  const custom = authorization.allowedRoles?.[action]
  const allowed = Array.isArray(custom) ? custom.map(String) : (DEFAULT_WORKFLOW_ACTION_ROLES[action] ?? ['operator'])
  if (allowed.includes('*') || allowed.includes(role)) return { allowed: true, role, action, allowedRoles: allowed }
  return {
    allowed: false, role, action, allowedRoles: allowed, code: 'CAIRNLINE_WORKFLOW_FORBIDDEN',
    reason: `cairnline_workflow action ${action} is not allowed for role ${role} (allowed: ${allowed.join(', ')})`,
  }
}

export function assertWorkflowAuthorized(input) {
  const decision = authorizeWorkflowAction(input)
  if (!decision.allowed) {
    const error = new Error(decision.reason)
    error.code = decision.code
    error.role = decision.role
    error.action = decision.action
    throw error
  }
  return decision
}
