// SPDX-License-Identifier: MIT
// G4b: mission-level parent account helpers. The mission total account
// `mission:<id>:total` is the single envelope over execution, evaluation and
// auxiliary calls; BudgetLedger's existing ancestor/subtree rollup enforces it
// when the mission account has limits and enforcement is requested.

/** @param {string} missionId */
export function missionAccountId(missionId) {
  const id = String(missionId ?? '').trim()
  if (!id) throw new Error('missionId is required')
  return `mission:${id}:total`
}

/**
 * Ensure the mission total parent exists. By default it is unlimited; pass
 * explicit limits to enable a mission cap under BudgetLedger enforcement.
 * @param {import('./ledger.js').BudgetLedger} ledger
 * @param {string} missionId
 * @param {{limits?: Record<string, number>}} [options]
 */
export function openMissionAccount(ledger, missionId, options = {}) {
  const id = missionAccountId(missionId)
  if (!ledger.hasAccount(id)) {
    ledger.openAccount(id, { kind: 'mission', limits: options.limits ?? {} })
  } else if (options.limits !== undefined) {
    ledger.setLimits(id, options.limits, { reason: 'mission limits configured', actor: 'mission-runtime' })
  }
  return id
}

/**
 * Open an execution/evaluation/auxiliary child directly under the mission
 * total, e.g. `mission:<id>:execution:<runId>`.
 * @param {import('./ledger.js').BudgetLedger} ledger
 * @param {string} missionId
 * @param {'execution'|'evaluation'|'auxiliary'|string} role
 * @param {string} childId
 * @param {{limits?: Record<string, number>, parentId?: string}} [options]
 */
export function openMissionChild(ledger, missionId, role, childId, options = {}) {
  const totalId = openMissionAccount(ledger, missionId)
  const id = `mission:${missionId}:${role}:${childId}`
  if (!ledger.hasAccount(id)) {
    ledger.openAccount(id, { kind: role, parentId: options.parentId ?? totalId, limits: options.limits ?? {} })
  }
  return id
}

/**
 * Ensure `session:<sessionId>` exists as a child of the mission total. Its
 * `session:<id>:aux` child (auto-review, session-title, ...) then rolls up
 * through the session account into the mission total automatically.
 * @param {import('./ledger.js').BudgetLedger} ledger
 * @param {string} missionId
 * @param {string} sessionId
 * @param {{limits?: Record<string, number>}} [options]
 */
export function openSessionUnderMission(ledger, missionId, sessionId, options = {}) {
  const totalId = openMissionAccount(ledger, missionId)
  const id = `session:${sessionId}`
  if (!ledger.hasAccount(id)) {
    ledger.openAccount(id, { kind: 'session', parentId: totalId, limits: options.limits ?? {} })
  }
  return id
}
