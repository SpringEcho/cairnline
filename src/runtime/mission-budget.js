// SPDX-License-Identifier: MIT
// G4b: minimal Mission budget coordinator. Persists session→mission bindings
// and attaches existing/new session accounts under `mission:<id>:total`.
// This is the accounting seam used by the future Mission Runtime; it does not
// implement the mission task engine itself.

import fs from 'node:fs'
import path from 'node:path'
import { missionAccountId, openMissionAccount } from '../budget/mission.js'
import { splitLimits } from '../budget/ledger.js'

export class MissionBudgetCoordinator {
  /**
   * @param {{ledger: import('../budget/ledger.js').BudgetLedger, file?: string|null}} options
   */
  constructor(options = {}) {
    this.ledger = options.ledger
    this.file = options.file ? path.resolve(options.file) : null
    this.roleBudgets = options.roleBudgets === true
    this.executionShare = Number.isFinite(options.executionShare) ? options.executionShare : 0.85
    this.evaluationShare = Number.isFinite(options.evaluationShare) ? options.evaluationShare : 0.15
    this.onChange = typeof options.onChange === 'function' ? options.onChange : null
    /** @type {Map<string, {createdAt: string, sessions: Map<string, {role: string, boundAt: string}>}>} */
    this.missions = new Map()
    this.load()
  }

  load() {
    if (!this.file || !fs.existsSync(this.file)) return
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'))
      const missions = parsed?.missions
      if (!missions || typeof missions !== 'object') return
      for (const [missionId, record] of Object.entries(missions)) {
        const sessions = new Map()
        for (const [sessionId, session] of Object.entries(record?.sessions ?? {})) {
          sessions.set(String(sessionId), { role: String(session?.role ?? 'execution'), boundAt: String(session?.boundAt ?? new Date().toISOString()) })
        }
        this.missions.set(String(missionId), {
          createdAt: String(record?.createdAt ?? new Date().toISOString()), sessions,
          roleBudgets: record?.roleBudgets === true,
          roleAccounts: record?.roleAccounts && typeof record.roleAccounts === 'object' ? { ...record.roleAccounts } : null,
        })
      }
    } catch {
      this.missions.clear()
    }
  }

  save() {
    if (!this.file) return
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true })
      const missions = {}
      for (const [missionId, record] of this.missions) {
        missions[missionId] = {
          createdAt: record.createdAt,
          sessions: Object.fromEntries([...record.sessions].map(([sessionId, s]) => [sessionId, { role: s.role, boundAt: s.boundAt }])),
          roleBudgets: record.roleBudgets === true,
          roleAccounts: record.roleAccounts ?? null,
        }
      }
      const tmp = `${this.file}.${process.pid}.tmp`
      fs.writeFileSync(tmp, JSON.stringify({ version: 1, missions }, null, 2) + '\n', 'utf8')
      fs.renameSync(tmp, this.file)
    } catch {
      // Persistence failure must not break live accounting; in-memory binding still works.
    }
  }

  _ensureRecord(missionId) {
    let record = this.missions.get(missionId)
    if (!record) {
      record = { createdAt: new Date().toISOString(), sessions: new Map(), roleBudgets: false, roleAccounts: null }
      this.missions.set(missionId, record)
    }
    return record
  }

  /**
   * @param {string} missionId
   * @param {{limits?: Record<string, number>}} [options]
   */
  createMission(missionId, options = {}) {
    const id = String(missionId)
    const accountId = missionAccountId(id)
    openMissionAccount(this.ledger, id, options.limits !== undefined ? { limits: options.limits } : {})
    const record = this._ensureRecord(id)
    if (this.roleBudgets) {
      const { execution, evaluation } = splitLimits(options.limits ?? {}, { execution: this.executionShare, evaluation: this.evaluationShare })
      const roleAccounts = { execution: `mission:${id}:execution`, evaluation: `mission:${id}:evaluation` }
      for (const [role, roleAccountId] of Object.entries(roleAccounts)) {
        const limits = role === 'execution' ? execution : evaluation
        if (!this.ledger.hasAccount(roleAccountId)) {
          this.ledger.openAccount(roleAccountId, { kind: role, parentId: accountId, limits })
        } else {
          this.ledger.setLimits(roleAccountId, limits, { reason: 'mission role limits configured', actor: 'mission-runtime' })
        }
      }
      record.roleBudgets = true
      record.roleAccounts = roleAccounts
    }
    this.save()
    return { missionId: id, accountId, limits: { ...this.ledger.accounts.get(accountId).limits }, roleAccounts: record.roleAccounts ? { ...record.roleAccounts } : null, createdAt: record.createdAt }
  }

  /**
   * Attach a session account (execution or evaluation role) under the mission
   * total. If the session account already exists, reparent it via the audited
   * `account.reparented` ledger event; its aux child then rolls up through it.
   * @param {string} missionId
   * @param {string} sessionId
   * @param {{role?: 'execution'|'evaluation'|string, limits?: Record<string, number>}} [options]
   */
  bindSession(missionId, sessionId, options = {}) {
    const id = String(missionId)
    const sid = String(sessionId)
    const accountId = missionAccountId(id)
    openMissionAccount(this.ledger, id)
    const record = this._ensureRecord(id)
    const role = String(options.role ?? 'execution')
    let parentId = accountId
    if ((role === 'execution' || role === 'evaluation') && record.roleBudgets && record.roleAccounts?.[role] && this.ledger.hasAccount(record.roleAccounts[role])) {
      parentId = record.roleAccounts[role]
    }
    const sessionAccountId = `session:${sid}`
    if (!this.ledger.hasAccount(sessionAccountId)) {
      this.ledger.openAccount(sessionAccountId, {
        kind: 'session', parentId,
        ...(options.limits !== undefined ? { limits: options.limits } : {}),
      })
    } else if (this.ledger.accounts.get(sessionAccountId).parentId !== parentId) {
      const moved = this.ledger.reparentAccount(sessionAccountId, parentId, { reason: 'mission bind session', actor: 'mission-runtime' })
      if (!moved.ok) throw new Error(`cannot bind session:${sid}: ${moved.code}`)
    }
    record.sessions.set(sid, { role, boundAt: new Date().toISOString() })
    this.save()
    if (this.onChange) { try { this.onChange({ missionId: id, sessionId: sid, role, parentId }) } catch { /* listener errors must not break binding */ } }
    return { missionId: id, accountId, sessionAccountId, role, parentId }
  }

  /** @param {string} sessionId */
  missionIdForSession(sessionId) {
    if (sessionId === undefined || sessionId === null) return null
    const sid = String(sessionId)
    for (const [missionId, record] of this.missions) if (record.sessions.has(sid)) return missionId
    return null
  }

  /** @param {string} sessionId */
  roleForSession(sessionId) {
    const sid = String(sessionId)
    for (const record of this.missions.values()) if (record.sessions.has(sid)) return record.sessions.get(sid).role
    return null
  }

  /**
   * @param {string} missionId
   * @param {Record<string, number>} limits
   * @param {{reason?: string}} [options]
   */
  setLimits(missionId, limits, options = {}) {
    const id = String(missionId)
    openMissionAccount(this.ledger, id)
    this.ledger.setLimits(missionAccountId(id), limits, { reason: options.reason ?? 'mission limits configured', actor: 'mission-runtime' })
    this._ensureRecord(id)
    this.save()
    return this.ledger.status(missionAccountId(id))
  }

  /** @param {string} missionId */
  status(missionId) {
    const id = String(missionId)
    openMissionAccount(this.ledger, id)
    return this.ledger.status(missionAccountId(id))
  }

  list() {
    return [...this.missions].map(([missionId, record]) => ({
      missionId, accountId: missionAccountId(missionId), createdAt: record.createdAt,
      sessions: [...record.sessions].map(([sessionId, s]) => ({ sessionId, ...s })),
    }))
  }
}
