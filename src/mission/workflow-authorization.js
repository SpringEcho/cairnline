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

export const DEFAULT_EVALUATOR_DENIED_TOOLS = Object.freeze([
  'write', 'edit', 'apply_patch', 'pwsh', 'bash', 'cua_run_code', 'cairnline_mission',
])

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

/**
 * Tools to deny for an agent based on its mission role (ADR-0027). Only
 * evaluation-bound sessions receive the read-only deny set; operator,
 * execution, guest and unbound sessions return [].
 * @param {{agent:any, config:any, coordinator:any}} input
 */
export function deniedToolsForAgent({ agent, config, coordinator } = {}) {
  const authorization = config?.mission?.authorization
  if (!authorization || authorization.enabled !== true) return []
  const role = workflowCallerRole({ exec: { agent }, coordinator, authorization })
  if (role !== 'evaluation') return []
  const configured = authorization.evaluationDeniedTools
  const list = Array.isArray(configured) ? configured : DEFAULT_EVALUATOR_DENIED_TOOLS
  return [...new Set(list.map(String))]
}
