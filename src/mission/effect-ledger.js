// SPDX-License-Identifier: MIT
// M2 Effect Ledger (ADR-0017): event-sourced intent/commit/fail/unknown/
// compensated records for tool side effects. Shares the Mission JSONL log
// (or a standalone JsonlLog/file). Never claims exactly-once; provides
// traceability, idempotency keys and conservative orphan reconciliation.

import { JsonlLog } from '../core/jsonl-log.js'
import { newId, sha256Hex, stableStringify } from '../core/util.js'

const SIDE_EFFECTS = new Set(['none', 'idempotent', 'non-idempotent'])
const TERMINAL = new Set(['committed', 'compensated'])

function fail(code, message) {
  const error = new Error(message)
  error.code = code
  return error
}

export class EffectLedger {
  /**
   * @param {{file?: string|null, log?: JsonlLog|null, clock?: () => number}} [options]
   */
  constructor(options = {}) {
    this.clock = options.clock ?? Date.now
    this.log = options.log ?? (options.file ? new JsonlLog(options.file) : null)
    /** @type {Map<string, any>} */
    this.effects = new Map()
    if (this.log) for (const event of this.log.events()) this._apply(event.type, event.data)
  }

  _append(type, data) {
    if (this.log) this.log.append(type, data)
    this._apply(type, data)
  }

  _apply(type, data) {
    switch (type) {
      case 'effect.intent': {
        if (this.effects.has(data.effectId)) return
        this.effects.set(data.effectId, {
          id: data.effectId, missionId: data.missionId, taskId: data.taskId ?? null,
          attemptId: data.attemptId, tool: data.tool, argsDigest: data.argsDigest ?? null,
          sideEffect: data.sideEffect, idempotencyKey: data.idempotencyKey,
          status: 'intent', externalRef: null, resultDigest: null, reason: null,
          createdAt: data.at, updatedAt: data.at,
        })
        return
      }
      case 'effect.committed': {
        const e = this.effects.get(data.effectId); if (!e) return
        e.status = 'committed'; e.externalRef = data.externalRef ?? null; e.resultDigest = data.resultDigest ?? null
        e.reason = null; e.updatedAt = data.at; return
      }
      case 'effect.failed': {
        const e = this.effects.get(data.effectId); if (!e) return
        e.status = 'failed'; e.reason = data.reason ?? 'failed'; e.updatedAt = data.at; return
      }
      case 'effect.unknown': {
        const e = this.effects.get(data.effectId); if (!e) return
        if (e.status === 'intent' || e.status === 'failed') { e.status = 'unknown'; e.reason = data.reason ?? 'unknown'; e.updatedAt = data.at }
        return
      }
      case 'effect.compensated': {
        const e = this.effects.get(data.effectId); if (!e) return
        e.status = 'compensated'; e.reason = data.reason ?? 'compensated'; e.updatedAt = data.at; return
      }
      default:
    }
  }

  _findByKey(key) {
    for (const e of this.effects.values()) if (e.idempotencyKey === key) return e
    return null
  }

  get(effectId) {
    const e = this.effects.get(effectId)
    return e ? structuredClone(e) : null
  }

  /**
   * Record intent BEFORE the side effect. A repeated idempotency key returns
   * the existing effect with replayed:true (do not execute again if committed).
   */
  beginIntent({ missionId, taskId = null, attemptId, tool, argsDigest = null, sideEffect = 'non-idempotent', idempotencyKey = null, toolCallId = null, at = this.clock() } = {}) {
    if (!missionId || !attemptId || !tool) throw fail('INVALID_EFFECT', 'missionId, attemptId and tool are required')
    if (!SIDE_EFFECTS.has(sideEffect)) throw fail('INVALID_EFFECT', 'sideEffect must be none, idempotent or non-idempotent')
    const key = idempotencyKey ?? `${attemptId}:${tool}:${toolCallId ?? sha256Hex(stableStringify(argsDigest ?? null)).slice(0, 16)}`
    const existing = this._findByKey(key)
    if (existing) return { effect: structuredClone(existing), replayed: true }
    const effectId = newId('eff')
    this._append('effect.intent', { effectId, missionId, taskId, attemptId, tool: String(tool), argsDigest, sideEffect, idempotencyKey: key, at })
    return { effect: this.get(effectId), replayed: false }
  }

  commit(effectId, { externalRef = null, resultDigest = null, at = this.clock() } = {}) {
    const e = this.effects.get(effectId); if (!e) throw fail('EFFECT_NOT_FOUND', `effect not found: ${effectId}`)
    if (e.status === 'committed') return this.get(effectId)
    if (!['intent', 'unknown'].includes(e.status)) throw fail('INVALID_STATE', `cannot commit effect in status ${e.status}`)
    this._append('effect.committed', { effectId, externalRef, resultDigest, at })
    return this.get(effectId)
  }

  fail(effectId, { reason = 'failed', at = this.clock() } = {}) {
    const e = this.effects.get(effectId); if (!e) throw fail('EFFECT_NOT_FOUND', `effect not found: ${effectId}`)
    if (!['intent'].includes(e.status)) throw fail('INVALID_STATE', `cannot fail effect in status ${e.status}`)
    this._append('effect.failed', { effectId, reason, at })
    return this.get(effectId)
  }

  markUnknown(effectId, { reason = 'unknown', at = this.clock() } = {}) {
    const e = this.effects.get(effectId); if (!e) throw fail('EFFECT_NOT_FOUND', `effect not found: ${effectId}`)
    if (!['intent', 'failed'].includes(e.status)) throw fail('INVALID_STATE', `cannot mark unknown from status ${e.status}`)
    this._append('effect.unknown', { effectId, reason, at })
    return this.get(effectId)
  }

  compensate(effectId, { reason = 'compensated', at = this.clock() } = {}) {
    const e = this.effects.get(effectId); if (!e) throw fail('EFFECT_NOT_FOUND', `effect not found: ${effectId}`)
    if (e.status === 'compensated') return this.get(effectId)
    if (!['unknown', 'failed', 'committed'].includes(e.status)) throw fail('INVALID_STATE', `cannot compensate effect in status ${e.status}`)
    this._append('effect.compensated', { effectId, reason, at })
    return this.get(effectId)
  }

  /**
   * Conservative crash reconciliation for one orphaned attempt: pending intents
   * of non-idempotent effects become unknown (never auto-retried); idempotent
   * or no-side-effect intents stay retryable.
   * @returns {{unknown: string[], retryable: string[], committed: string[]}}
   */
  handleOrphanedAttempt(attemptId, { at = this.clock() } = {}) {
    const out = { unknown: [], retryable: [], committed: [] }
    for (const e of [...this.effects.values()]) {
      if (e.attemptId !== attemptId) continue
      if (e.status === 'committed') out.committed.push(e.id)
      else if (e.status === 'intent') {
        if (e.sideEffect === 'idempotent' || e.sideEffect === 'none') out.retryable.push(e.id)
        else { this._append('effect.unknown', { effectId: e.id, reason: 'attempt-orphaned-unresolved-intent', at }); out.unknown.push(e.id) }
      } else if (e.status === 'unknown') out.unknown.push(e.id)
    }
    return out
  }

  list(filter = {}) {
    return [...this.effects.values()]
      .filter((e) => (!filter.missionId || e.missionId === filter.missionId) && (!filter.attemptId || e.attemptId === filter.attemptId) && (!filter.status || e.status === filter.status))
      .map((e) => structuredClone(e))
  }
}

/**
 * Execute a tool body with intent-first accounting. On throw, marks the effect
 * failed (known failure) and rethrows. A replayed committed intent is not
 * executed again; callers decide how to reconcile unknown/replayed intents.
 * @template T
 * @param {EffectLedger} ledger
 * @param {any} meta
 * @param {() => Promise<T> | T} execute
 * @param {(result: T) => {externalRef?: string, resultDigest?: string}} [describe]
 */
export async function runToolEffect(ledger, meta, execute, describe = () => ({})) {
  const { effect, replayed } = ledger.beginIntent(meta)
  if (replayed && (effect.status === 'committed' || TERMINAL.has(effect.status))) return { effect, result: undefined, replayed: true }
  if (replayed && effect.status === 'unknown') throw fail('EFFECT_UNKNOWN', `effect ${effect.id} is unknown; refusing automatic retry`)
  try {
    const result = await execute()
    const described = describe(result) ?? {}
    const committed = ledger.commit(effect.id, {
      externalRef: described.externalRef ?? null,
      resultDigest: described.resultDigest ?? sha256Hex(stableStringify(result ?? null)),
      at: ledger.clock(),
    })
    return { effect: committed, result, replayed: false }
  } catch (error) {
    if (error?.code === 'EFFECT_UNKNOWN') throw error
    try { ledger.fail(effect.id, { reason: error?.message ?? String(error), at: ledger.clock() }) } catch { /* best-effort known-failure record */ }
    throw error
  }
}
