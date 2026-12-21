// SPDX-License-Identifier: MIT
// M2 automatic tool→EffectLedger interception (ADR-0021). Designed as a
// DSH `tools/execute` around-dispatch wrapper: resolve the active mission
// attempt from the calling DSH session, record intent BEFORE next(), commit on
// a successful ToolExecutionResult, record failed on isError results/throws.

import { argsDigest, sha256Hex, stableStringify } from '../core/util.js'

const DEFAULT_READ_ONLY_TOOLS = new Set([
  'read', 'glob', 'grep', 'web_search', 'web_fetch', 'skill', 'todo_write',
  'cairnline_tool_search', 'cairnline_budget', 'cairnline_mission', 'cairnline_memory', 'cairnline_proposals', 'cairnline_compact', 'cairnline_dashboard', 'cairnline_isolation',
])

/** Conservative default: known read-only tools -> none, everything else non-idempotent. */
export function defaultSideEffectForTool(toolName) {
  return DEFAULT_READ_ONLY_TOOLS.has(String(toolName)) ? 'none' : 'non-idempotent'
}

function effectError(code, message) {
  const error = new Error(message)
  error.code = code
  return error
}

/**
 * @param {{
 *   runtime: import('./runtime.js').MissionRuntime,
 *   effects?: any,
 *   sideEffectForTool?: (tool:string, exec:any, attempt:any)=>'none'|'idempotent'|'non-idempotent',
 *   sessionIdForExec?: (exec:any)=>string|null|undefined,
 *   toolCallIdForExec?: (exec:any)=>string,
 * }} options
 * @returns {(exec:any, next:()=>Promise<any>)=>Promise<any>}
 */
export function createToolEffectInterceptor(options = {}) {
  const { runtime, effects = runtime?.effects } = options
  if (!runtime || !effects) throw new TypeError('createToolEffectInterceptor requires runtime and effects')
  const sideEffectForTool = options.sideEffectForTool ?? defaultSideEffectForTool
  const sessionIdForExec = options.sessionIdForExec ?? ((exec) => exec?.agent?.session?.id ?? exec?.sessionId ?? null)
  const toolCallIdForExec = options.toolCallIdForExec ?? ((exec) => String(exec?.callId ?? ''))
  return async function interceptToolEffect(exec, next) {
    if (!exec || typeof exec.name !== 'string' || typeof next !== 'function') return next()
    const sessionId = sessionIdForExec(exec)
    if (!sessionId) return next()
    const attempt = typeof runtime.findActiveAttemptBySession === 'function' ? runtime.findActiveAttemptBySession(sessionId) : null
    if (!attempt) return next()
    const sideEffect = sideEffectForTool(exec.name, exec, attempt)
    if (sideEffect === 'none' || sideEffect === undefined || sideEffect === null) return next()
    const meta = {
      missionId: attempt.missionId, taskId: attempt.taskId, attemptId: attempt.id,
      tool: exec.name, argsDigest: argsDigest(exec.arguments ?? null),
      sideEffect, toolCallId: toolCallIdForExec(exec),
    }
    const { effect, replayed } = effects.beginIntent(meta)
    if (replayed) {
      if (effect.status === 'intent' && sideEffect === 'idempotent') {
        // Idempotent retry after a crash may proceed with the same intent record.
      } else if (effect.status === 'unknown') {
        throw effectError('EFFECT_UNKNOWN', `effect ${effect.id} is unknown; refusing automatic retry of ${exec.name}`)
      } else if (effect.status === 'intent') {
        throw effectError('EFFECT_UNRESOLVED', `effect ${effect.id} is an unresolved non-idempotent intent; refusing automatic retry of ${exec.name}`)
      } else {
        throw effectError('EFFECT_REPLAYED', `effect ${effect.id} already ${effect.status}; refusing automatic replay of ${exec.name}`)
      }
    }
    try {
      const result = await next()
      if (result && result.isError === true) {
        const reason = String(result.error?.message ?? result.error?.code ?? 'tool returned error')
        const current = effects.get(effect.id)
        if (current && (current.status === 'intent' || current.status === 'unknown')) effects.fail(effect.id, { reason })
      } else {
        const resultDigest = `sha256:${sha256Hex(stableStringify(result?.value ?? result?.content ?? result ?? null))}`
        effects.commit(effect.id, { resultDigest })
      }
      return result
    } catch (error) {
      try {
        const current = effects.get(effect.id)
        if (current && current.status === 'intent') effects.fail(effect.id, { reason: error?.message ?? String(error) })
      } catch { /* failure recording must not hide the tool error */ }
      throw error
    }
  }
}
