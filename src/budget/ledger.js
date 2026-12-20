// SPDX-License-Identifier: MIT
// Durable budget ledger: reserve -> settle/release, hard caps, soft thresholds,
// and audit-friendly circuit-breaker status. Stored as JSONL events (ADR-0002).

import { newId } from '../core/util.js'
import { PriceTable } from './pricing.js'

/** Buckets that participate in reserve/settle accounting. */
export const RESERVABLE_BUCKETS = ['tokensIn', 'tokensOut', 'costMicros', 'toolCalls']
/** All budget buckets, including wall-clock time (computed, never reserved). */
export const BUDGET_BUCKETS = [...RESERVABLE_BUCKETS, 'wallMs']

/**
 * @param {unknown} limit
 * @returns {number|undefined}
 */
function finiteLimit(limit) {
  return typeof limit === 'number' && Number.isFinite(limit) && limit >= 0 ? limit : undefined
}

/** @param {Record<string, unknown>|undefined} limits */
export function normalizeLimits(limits) {
  const out = {}
  for (const bucket of BUDGET_BUCKETS) {
    const value = finiteLimit(limits?.[bucket])
    if (value !== undefined) out[bucket] = value
  }
  return out
}

function zeroBuckets() {
  return { tokensIn: 0, tokensOut: 0, costMicros: 0, toolCalls: 0 }
}

function normalizeBuckets(buckets) {
  const out = zeroBuckets()
  for (const bucket of RESERVABLE_BUCKETS) {
    const value = Number(buckets?.[bucket] ?? 0)
    if (!Number.isFinite(value) || value < 0) throw new Error(`invalid budget bucket ${bucket}: ${buckets?.[bucket]}`)
    out[bucket] = Math.round(value)
  }
  return out
}

/**
 * Split a mission total into protected execution/evaluation sub-account limits.
 * @param {Record<string, number>} total
 * @param {{execution?: number, evaluation?: number}} [split]
 */
export function splitLimits(total, split = {}) {
  const executionRatio = split.execution ?? 0.85
  const evaluationRatio = split.evaluation ?? 0.15
  if (executionRatio < 0 || evaluationRatio < 0 || Math.abs(executionRatio + evaluationRatio - 1) > 1e-9) {
    throw new Error('split ratios must be non-negative and sum to 1')
  }
  const normalized = normalizeLimits(total)
  const execution = {}
  const evaluation = {}
  for (const [bucket, value] of Object.entries(normalized)) {
    const e = Math.floor(value * executionRatio)
    execution[bucket] = e
    evaluation[bucket] = value - e
  }
  return { execution, evaluation }
}

export class BudgetLedger {
  /**
   * @param {object} [options]
   * @param {import('../core/jsonl-log.js').JsonlLog|null} [options.log]
   * @param {import('../core/sqlite-projection.js').SqliteProjection|null} [options.projection]
   * @param {Record<string, Record<string, number>>} [options.prices]
   * @param {Record<string, any>} [options.priceMeta]
   * @param {Record<string, number>} [options.defaultLimits]
   * @param {number} [options.softRatio]
   * @param {() => number} [options.now]
   */
  constructor(options = {}) {
    this.log = options.log ?? null
    this.projection = options.projection ?? null
    this.prices = options.prices instanceof PriceTable ? options.prices : new PriceTable(options.prices ?? {}, options.priceMeta ?? {})
    this.defaultLimits = normalizeLimits(options.defaultLimits ?? {})
    this.softRatio = options.softRatio ?? 0.8
    this.now = options.now ?? Date.now
    /** @type {Map<string, any>} */
    this.accounts = new Map()
    /** @type {Map<string, any>} */
    this.reservations = new Map()
    if (this.log) this._restore(this.log.events())
  }

  _emit(type, data) {
    if (!this.log) return null
    const event = this.log.append(type, data)
    if (this.projection) this.projection.ingest(event)
    return event
  }

  _restore(events) {
    this.accounts.clear()
    this.reservations.clear()
    for (const event of events) this._apply(event.type, event.data, false)
  }

  _apply(type, data, live) {
    switch (type) {
      case 'account.opened': {
        if (this.accounts.has(data.accountId)) return
        this.accounts.set(data.accountId, {
          id: data.accountId,
          kind: data.kind ?? 'session',
          parentId: data.parentId ?? null,
          limits: normalizeLimits(data.limits),
          settled: { ...zeroBuckets(), ...(data.settled ?? {}) },
          reserved: zeroBuckets(),
          createdAt: data.createdAt ?? this.now(),
          wallStartAt: data.wallStartAt ?? data.createdAt ?? this.now(),
          revision: 0,
        })
        return
      }
      case 'budget.reserved': {
        const account = this.accounts.get(data.accountId)
        if (!account) return
        this.reservations.set(data.reservationId, {
          id: data.reservationId,
          accountId: data.accountId,
          buckets: normalizeBuckets(data.buckets),
          route: data.meta?.route,
          meta: data.meta,
          status: 'reserved',
          createdAt: data.createdAt ?? this.now(),
        })
        for (const bucket of RESERVABLE_BUCKETS) account.reserved[bucket] += Number(data.buckets?.[bucket] ?? 0)
        account.revision++
        return
      }
      case 'budget.settled': {
        const reservation = this.reservations.get(data.reservationId)
        if (!reservation || reservation.status !== 'reserved') return
        const account = this.accounts.get(reservation.accountId)
        if (account) {
          for (const bucket of RESERVABLE_BUCKETS) {
            account.reserved[bucket] = Math.max(0, account.reserved[bucket] - reservation.buckets[bucket])
          }
          const actual = normalizeBuckets(data.actual)
          for (const bucket of RESERVABLE_BUCKETS) account.settled[bucket] += actual[bucket]
          account.revision++
        }
        reservation.status = 'settled'
        reservation.actual = normalizeBuckets(data.actual)
        reservation.settledAt = data.settledAt ?? this.now()
        return
      }
      case 'budget.released': {
        const reservation = this.reservations.get(data.reservationId)
        if (!reservation || reservation.status !== 'reserved') return
        const account = this.accounts.get(reservation.accountId)
        if (account) {
          for (const bucket of RESERVABLE_BUCKETS) {
            account.reserved[bucket] = Math.max(0, account.reserved[bucket] - reservation.buckets[bucket])
          }
          account.revision++
        }
        reservation.status = 'released'
        reservation.releaseReason = data.reason
        reservation.releasedAt = data.releasedAt ?? this.now()
        return
      }
      case 'budget.charged': {
        const account = this.accounts.get(data.accountId)
        if (!account) return
        const actual = normalizeBuckets(data.buckets)
        for (const bucket of RESERVABLE_BUCKETS) account.settled[bucket] += actual[bucket]
        account.revision++
        return
      }
      case 'budget.limit_changed': {
        const account = this.accounts.get(data.accountId)
        if (!account) return
        account.limits = normalizeLimits(data.limits)
        account.revision++
        return
      }
      case 'account.reparented': {
        const account = this.accounts.get(data.accountId)
        if (!account) return
        account.parentId = data.parentId ?? null
        account.revision++
        return
      }
      case 'budget.reserve_denied': {
        const account = this.accounts.get(data.accountId)
        if (account) account.denials = (account.denials ?? 0) + 1
        return
      }
      default:
    }
  }

  _record(type, data) {
    this._apply(type, data, true)
    return this._emit(type, data)
  }

  /** @param {string} accountId */
  hasAccount(accountId) {
    return this.accounts.has(accountId)
  }

  /**
   * @param {string} accountId
   * @param {{limits?: Record<string, number>, kind?: string, parentId?: string|null}} [spec]
   */
  openAccount(accountId, spec = {}) {
    if (this.accounts.has(accountId)) return this.accounts.get(accountId)
    let parentId = spec.parentId ?? null
    if (parentId === null && accountId.endsWith(':aux')) {
      const inferred = accountId.slice(0, -4)
      if (inferred !== accountId && this.accounts.has(inferred)) parentId = inferred
    }
    const data = {
      accountId,
      kind: spec.kind ?? 'session',
      parentId,
      limits: normalizeLimits(spec.limits ?? this.defaultLimits),
      createdAt: this.now(),
      wallStartAt: this.now(),
    }
    this._record('account.opened', data)
    return this.accounts.get(accountId)
  }

  ensureAccount(accountId) {
    if (!this.accounts.has(accountId)) this.openAccount(accountId)
    return this.accounts.get(accountId)
  }

  /**
   * Explicitly move an account under another parent (audited). Used when a
   * Mission Runtime binds an already-open session to `mission:<id>:total`.
   * @param {string} accountId
   * @param {string} newParentId
   * @param {{reason?: string, actor?: string}} [options]
   */
  reparentAccount(accountId, newParentId, options = {}) {
    const account = this.accounts.get(accountId)
    if (!account) return { ok: false, code: 'UNKNOWN_ACCOUNT' }
    const parent = this.accounts.get(newParentId)
    if (!parent) return { ok: false, code: 'UNKNOWN_PARENT' }
    if (newParentId === accountId) return { ok: false, code: 'CYCLIC_PARENT' }
    const seen = new Set()
    let cursor = parent
    while (cursor && !seen.has(cursor.id)) {
      if (cursor.id === accountId) return { ok: false, code: 'CYCLIC_PARENT' }
      seen.add(cursor.id)
      const parentId = this._parentIdOf(cursor)
      cursor = parentId === null ? null : this.accounts.get(parentId)
    }
    if (account.parentId === newParentId) return { ok: true, changed: false, accountId, parentId: newParentId }
    this._record('account.reparented', {
      accountId, parentId: newParentId, previousParentId: account.parentId ?? null,
      reason: options.reason ?? '', actor: options.actor ?? 'mission-runtime', at: this.now(),
    })
    return { ok: true, changed: true, accountId, parentId: newParentId }
  }

  _limit(account, bucket) {
    const value = account.limits?.[bucket]
    return typeof value === 'number' ? value : undefined
  }

  /**
   * Parent lookup for budget rollup. New accounts store parentId explicitly;
   * accounts opened before M1.1 (notably `<session>:aux`) are inferred from
   * the suffix so historical ledgers keep working without rewrites.
   * @param {any} account
   */
  _parentIdOf(account) {
    if (account.parentId && account.parentId !== account.id && this.accounts.has(account.parentId)) return account.parentId
    if (account.id.endsWith(':aux')) {
      const base = account.id.slice(0, -4)
      if (base !== account.id && this.accounts.has(base)) return base
    }
    return null
  }

  /** @param {any} account */
  _ancestorChain(account) {
    const chain = []
    const seen = new Set()
    let cursor = account
    while (cursor && !seen.has(cursor.id)) {
      seen.add(cursor.id)
      chain.push(cursor)
      const parentId = this._parentIdOf(cursor)
      cursor = parentId === null ? null : this.accounts.get(parentId)
    }
    return chain
  }

  /** @param {string} accountId */
  _subtreeIds(accountId) {
    const ids = new Set([accountId])
    let grew = true
    while (grew) {
      grew = false
      for (const account of this.accounts.values()) {
        if (ids.has(account.id)) continue
        const parentId = this._parentIdOf(account)
        if (parentId !== null && ids.has(parentId)) {
          ids.add(account.id)
          grew = true
        }
      }
    }
    return [...ids]
  }

  /**
   * Sum one bucket view over an account and all of its descendants.
   * @param {string} accountId
   * @param {'settled'|'reserved'} field
   */
  _subtreeBuckets(accountId, field) {
    const total = zeroBuckets()
    for (const id of this._subtreeIds(accountId)) {
      const account = this.accounts.get(id)
      if (!account) continue
      for (const bucket of RESERVABLE_BUCKETS) total[bucket] += account[field][bucket] ?? 0
    }
    return total
  }

  /**
   * Compute remaining capacity and circuit-breaker status.
   * For a parent account, settled/reserved/remaining cover the whole subtree
   * (conversation + auxiliary children + any other descendants). ownSettled
   * and ownReserved expose the account's direct spend separately.
   * @param {string} accountId
   */
  status(accountId) {
    const account = this.ensureAccount(accountId)
    const now = this.now()
    const wallMs = Math.max(0, now - account.wallStartAt)
    const ownSettled = { ...account.settled }
    const ownReserved = { ...account.reserved }
    const settled = this._subtreeBuckets(accountId, 'settled')
    const reserved = this._subtreeBuckets(accountId, 'reserved')
    const childAccountIds = this._subtreeIds(accountId).filter((id) => id !== accountId)
    const remaining = {}
    const exceededBuckets = []
    let pressure = 0
    for (const bucket of BUDGET_BUCKETS) {
      const limit = this._limit(account, bucket)
      const used = bucket === 'wallMs' ? wallMs : settled[bucket] + reserved[bucket]
      if (limit === undefined) {
        remaining[bucket] = null
        continue
      }
      remaining[bucket] = Math.max(0, limit - used)
      const ratio = limit === 0 ? (used > 0 ? 1 : 0) : used / limit
      pressure = Math.max(pressure, ratio)
      if (used >= limit) exceededBuckets.push(bucket)
    }
    return {
      accountId,
      limits: { ...account.limits },
      settled,
      reserved,
      ownSettled,
      ownReserved,
      childAccountIds,
      remaining,
      wallMs,
      pressure,
      softExceeded: pressure >= this.softRatio,
      hardExceeded: exceededBuckets.length > 0,
      exceededBuckets,
      at: now,
    }
  }

  /**
   * Reserve budget before an operation. Fails closed when any bucket would exceed its limit.
   * @param {string} accountId
   * @param {Record<string, number>} buckets
   * @param {{meta?: Record<string, unknown>, enforce?: boolean}} [options]
   */
  reserve(accountId, buckets, options = {}) {
    const account = this.ensureAccount(accountId)
    const requested = normalizeBuckets(buckets)
    let costMicros = requested.costMicros
    if (costMicros === 0 && options.meta?.route && (requested.tokensIn > 0 || requested.tokensOut > 0)) {
      costMicros = this.prices.estimateCost(String(options.meta.route), requested, { at: this.now() })
    }
    // Check the requesting account and every ancestor. Parent limits cover the
    // whole subtree, so conversation and auxiliary spend share one total cap.
    // enforce:false is advisory mode: the reservation is still recorded and
    // settled, but limits do not block the operation (ADR-0011).
    for (const scope of options.enforce === false ? [] : this._ancestorChain(account)) {
      const settled = this._subtreeBuckets(scope.id, 'settled')
      const reserved = this._subtreeBuckets(scope.id, 'reserved')
      for (const bucket of RESERVABLE_BUCKETS) {
        const limit = this._limit(scope, bucket)
        if (limit === undefined) continue
        const used = settled[bucket] + reserved[bucket]
        const amount = bucket === 'costMicros' ? costMicros : requested[bucket]
        if (used + amount > limit) {
          const scopeNote = scope.id === accountId ? '' : ` on parent ${scope.id}`
          const reason = `budget ${bucket} exceeded${scopeNote}: used ${used} + requested ${amount} > limit ${limit}`
          this._record('budget.reserve_denied', {
            accountId, scopeAccountId: scope.id, requested: { ...requested, costMicros }, bucket, used, limit, at: this.now(),
          })
          return { ok: false, code: 'BUDGET_EXCEEDED', bucket, scopeAccountId: scope.id, reason, remaining: Math.max(0, limit - used) }
        }
      }
    }
    const reservationId = newId('rsv')
    const data = {
      reservationId,
      accountId,
      buckets: { ...requested, costMicros },
      meta: options.meta ?? null,
      createdAt: this.now(),
    }
    this._record('budget.reserved', data)
    return { ok: true, reservationId, buckets: { ...requested, costMicros } }
  }

  /**
   * @param {string} reservationId
   * @param {{tokensIn?:number,tokensOut?:number,costMicros?:number,toolCalls?:number}} actual
   * @param {{estimated?: boolean}} [options]
   */
  settle(reservationId, actual, options = {}) {
    const reservation = this.reservations.get(reservationId)
    if (!reservation) return { ok: false, code: 'UNKNOWN_RESERVATION' }
    if (reservation.status !== 'reserved') return { ok: false, code: 'RESERVATION_NOT_OPEN', status: reservation.status }
    const normalized = normalizeBuckets(actual)
    this._record('budget.settled', {
      reservationId,
      actual: normalized,
      estimated: options.estimated === true,
      settledAt: this.now(),
    })
    return { ok: true, status: this.status(reservation.accountId) }
  }

  release(reservationId, reason = 'released') {
    const reservation = this.reservations.get(reservationId)
    if (!reservation) return { ok: false, code: 'UNKNOWN_RESERVATION' }
    if (reservation.status !== 'reserved') return { ok: false, code: 'RESERVATION_NOT_OPEN', status: reservation.status }
    this._record('budget.released', { reservationId, reason, releasedAt: this.now() })
    return { ok: true }
  }

  /**
   * Charge actual usage without a reservation (e.g. tool calls counted after completion).
   * @param {string} accountId
   * @param {Record<string, number>} buckets
   * @param {{meta?: Record<string, unknown>}} [options]
   */
  charge(accountId, buckets, options = {}) {
    this.ensureAccount(accountId)
    const normalized = normalizeBuckets(buckets)
    this._record('budget.charged', { accountId, buckets: normalized, meta: options.meta ?? null, at: this.now() })
    return { ok: true, status: this.status(accountId) }
  }

  /**
   * Change limits (explicit human action; audited).
   * @param {string} accountId
   * @param {Record<string, number>} limits
   * @param {{reason?: string, actor?: string}} [options]
   */
  setLimits(accountId, limits, options = {}) {
    this.ensureAccount(accountId)
    this._record('budget.limit_changed', {
      accountId, limits: normalizeLimits(limits), reason: options.reason ?? '', actor: options.actor ?? 'user', at: this.now(),
    })
    return this.status(accountId)
  }

  /**
   * Convert a provider TokenUsage + route into settle buckets.
   * @param {string} route
   * @param {import('../core/types.js').TokenUsageLike} usage
   */
  usageBuckets(route, usage) {
    return this.prices.priceUsage(route, usage, { at: this.now() }).buckets
  }

  listReservations() {
    return [...this.reservations.values()].map((r) => ({ ...r, buckets: { ...r.buckets } }))
  }
}
