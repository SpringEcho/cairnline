// SPDX-License-Identifier: MIT
// Persistent, scoped, revocable grants ("approval memory"). Grants are
// appended to a JSONL log and folded back on load (ADR-0002).

import { newId } from '../core/util.js'

export class GrantStore {
  /**
   * @param {{log?: import('../core/jsonl-log.js').JsonlLog|null, now?: () => number, ttlMs?: number, usesLeft?: number|null}} [options]
   */
  constructor(options = {}) {
    this.log = options.log ?? null
    this.now = options.now ?? Date.now
    this.defaultTtlMs = options.ttlMs ?? 8 * 60 * 60 * 1000
    this.defaultUsesLeft = options.usesLeft === undefined ? 5 : options.usesLeft
    /** @type {Map<string, any>} */
    this.grants = new Map()
    if (this.log) {
      for (const event of this.log.events()) this._apply(event.type, event.data)
    }
  }

  _emit(type, data) {
    if (this.log) this.log.append(type, data)
  }

  _apply(type, data) {
    switch (type) {
      case 'grant.added':
        this.grants.set(data.id, {
          id: data.id,
          tool: data.tool,
          argsDigest: data.argsDigest ?? null,
          sessionId: data.sessionId ?? null,
          expiresAt: data.expiresAt ?? null,
          usesLeft: data.usesLeft ?? null,
          issuedBy: data.issuedBy ?? 'approval',
          reason: data.reason ?? '',
          createdAt: data.createdAt ?? this.now(),
          revokedAt: null,
          usedCount: 0,
        })
        return
      case 'grant.used': {
        const grant = this.grants.get(data.id)
        if (grant && grant.usesLeft !== null) grant.usesLeft = Math.max(0, grant.usesLeft - 1)
        if (grant) grant.usedCount++
        return
      }
      case 'grant.revoked': {
        const grant = this.grants.get(data.id)
        if (grant) { grant.revokedAt = data.at ?? this.now(); grant.revokeReason = data.reason ?? '' }
        return
      }
      default:
    }
  }

  _record(type, data) {
    this._apply(type, data)
    this._emit(type, data)
  }

  /**
   * Remember an approval.
   * @param {{tool: string, argsDigest?: string|null, sessionId?: string|null, ttlMs?: number|null, usesLeft?: number|null, issuedBy?: string, reason?: string}} spec
   */
  add(spec) {
    if (!spec?.tool) throw new Error('grant requires a tool name')
    const createdAt = this.now()
    const ttlMs = spec.ttlMs === undefined ? this.defaultTtlMs : spec.ttlMs
    const usesLeft = spec.usesLeft === undefined ? this.defaultUsesLeft : spec.usesLeft
    const data = {
      id: newId('grant'),
      tool: spec.tool,
      argsDigest: spec.argsDigest ?? null,
      sessionId: spec.sessionId ?? null,
      expiresAt: ttlMs === null ? null : createdAt + ttlMs,
      usesLeft: usesLeft === null ? null : Math.max(0, Math.floor(usesLeft)),
      issuedBy: spec.issuedBy ?? 'approval',
      reason: spec.reason ?? '',
      createdAt,
    }
    this._record('grant.added', data)
    return { ...this.grants.get(data.id) }
  }

  isActive(grant, now = this.now()) {
    if (!grant || grant.revokedAt !== null) return false
    if (grant.expiresAt !== null && now >= grant.expiresAt) return false
    if (grant.usesLeft !== null && grant.usesLeft <= 0) return false
    return true
  }

  /**
   * Find the most specific active grant matching a call.
   * @param {{tool: string, digest?: string, sessionId?: string|null}} request
   */
  findMatch(request) {
    const now = this.now()
    const matches = [...this.grants.values()].filter((grant) => {
      if (!this.isActive(grant, now)) return false
      if (grant.tool !== '*' && grant.tool !== request.tool) return false
      if (grant.argsDigest !== null && grant.argsDigest !== request.digest) return false
      if (grant.sessionId !== null && grant.sessionId !== request.sessionId) return false
      return true
    })
    matches.sort((a, b) => {
      const specificity = (g) => (g.argsDigest !== null ? 2 : 0) + (g.sessionId !== null ? 1 : 0)
      return specificity(b) - specificity(a) || a.createdAt - b.createdAt
    })
    return matches[0] ?? null
  }

  /** Consume one use of a finite grant. */
  consume(id) {
    const grant = this.grants.get(id)
    if (!grant) return null
    this._record('grant.used', { id, at: this.now() })
    return this.grants.get(id)
  }

  revoke(id, options = {}) {
    if (!this.grants.has(id)) return { ok: false, code: 'UNKNOWN_GRANT' }
    this._record('grant.revoked', { id, at: this.now(), reason: options.reason ?? '' })
    return { ok: true, grant: this.grants.get(id) }
  }

  list(options = {}) {
    const now = this.now()
    const all = [...this.grants.values()].map((g) => ({ ...g }))
    return options.activeOnly ? all.filter((g) => this.isActive(g, now)) : all
  }
}
