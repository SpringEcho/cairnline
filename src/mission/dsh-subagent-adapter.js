// SPDX-License-Identifier: MIT
// M2 DSH subagent adapters (ADR-0019): implement worker/evaluator interfaces
// on top of DSH's public subagent service (`ctx.subagents.startActivation`).
// The service/parent agent are injected, so adapters are testable with a fake
// service and usable in a live DSH host without importing @deepseek-ai/*.

import { sha256Hex, stableStringify } from '../core/util.js'
import { formatHandoff } from './handoff.js'

function contentToText(output) {
  if (typeof output === 'string') return output
  if (Array.isArray(output)) return output.map((block) => block && block.type === 'text' && typeof block.text === 'string' ? block.text : '').filter(Boolean).join('\n')
  if (output && typeof output === 'object' && typeof output.text === 'string') return output.text
  return ''
}

function parseJsonFromText(text) {
  if (typeof text !== 'string') return null
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const candidates = []
  if (fenced) candidates.push(fenced[1])
  candidates.push(text)
  for (const candidate of candidates) {
    try { return JSON.parse(candidate.trim()) } catch { /* try next */ }
  }
  const start = text.indexOf('{'); const end = text.lastIndexOf('}')
  if (start >= 0 && end > start) {
    try { return JSON.parse(text.slice(start, end + 1)) } catch { /* ignore */ }
  }
  return null
}

function activationRequest(base, prompt, cwd = undefined) {
  const blocks = Array.isArray(prompt) ? prompt : [{ type: 'text', text: String(prompt ?? '') }]
  const request = { provider: base.provider, label: base.label, prompt: blocks, parent: base.parent, delivery: base.delivery, signal: base.signal ?? new AbortController().signal }
  if (cwd) request.cwd = cwd
  if (base.name) request.name = base.name
  if (base.agentOptions) request.agentOptions = base.agentOptions
  return request
}

function subagentFailure(result, role) {
  const error = new Error(`${role} subagent ended with ${result?.stopReason ?? 'unknown'}${result?.diagnostic ? `: ${result.diagnostic}` : ''}`)
  error.code = 'SUBAGENT_FAILED'
  error.stopReason = result?.stopReason
  return error
}

export class DshSubagentWorkerAdapter {
  /**
   * @param {{id?: string, subagents: any, parent: any, provider?: string, name?: string, label?: string, delivery?: 'caller'|'parent', agentOptions?: any, signal?: AbortSignal, promptBuilder?: (input:any)=>string}} options
   */
  constructor(options = {}) {
    if (!options.subagents || typeof options.subagents.startActivation !== 'function') throw new TypeError('DshSubagentWorkerAdapter requires subagents.startActivation')
    if (!options.parent) throw new TypeError('DshSubagentWorkerAdapter requires parent agent')
    this.id = options.id ?? 'dsh-subagent-worker'
    this.subagents = options.subagents
    this.parent = options.parent
    this.provider = options.provider ?? 'spawn'
    this.name = options.name
    this.label = options.label ?? 'cairnline-worker'
    this.delivery = options.delivery ?? 'caller'
    this.agentOptions = options.agentOptions
    this.signal = options.signal
    this.promptBuilder = options.promptBuilder
    this.cwd = options.cwd
    this.cwdBuilder = options.cwdBuilder
  }

  _defaultPrompt({ missionId, task, handoff }) {
    const lines = [
      `You are a Cairnline worker executing mission ${missionId}, task ${task.id}.`,
      `Task goal: ${task.goal}`,
      `Respond with your final result only. If you produce structured fields, you may include output/checkpoint/handoff.`,
    ]
    if (handoff) lines.push('', formatHandoff(handoff))
    return lines.join('\n')
  }

  async run(input = {}) {
    if (!input.task) throw new TypeError('DshSubagentWorkerAdapter.run requires task')
    const cwd = typeof this.cwdBuilder === 'function' ? await this.cwdBuilder(input) : (this.cwd ?? input.cwd)
    const prompt = this.promptBuilder ? this.promptBuilder({ ...input, cwd }) : this._defaultPrompt(input)
    const activation = await this.subagents.startActivation(activationRequest(this, prompt, cwd))
    try {
      // Bind the live child session to the active attempt so automatic tool→
      // EffectLedger interception can resolve mission/task/attempt from it.
      if (activation.childId && input.runtime && typeof input.runtime.bindAttemptSession === 'function' && input.attempt?.id) {
        input.runtime.bindAttemptSession(input.attempt.id, activation.childId)
      }
      const result = await activation.result
      if (result?.stopReason && result.stopReason !== 'completed') throw subagentFailure(result, 'worker')
      const structured = result?.structured
      if (structured && typeof structured === 'object' && !Array.isArray(structured) && ('output' in structured || 'checkpoint' in structured || 'handoff' in structured)) {
        return {
          output: structured.output ?? null,
          checkpoint: structured.checkpoint ?? (activation.childId ? { sessionSeq: 0, childId: activation.childId } : null),
          handoff: structured.handoff ?? null,
        }
      }
      const text = contentToText(result?.output)
      return {
        output: structured !== undefined ? structured : { text },
        checkpoint: activation.childId ? { sessionSeq: 0, childId: activation.childId } : null,
        handoff: null,
      }
    } finally {
      try { await activation.dispose?.() } catch { /* cleanup is best-effort after result capture */ }
    }
  }
}

export class DshSubagentEvaluator {
  /**
   * @param {{id?: string, subagents: any, parent: any, provider?: string, name?: string, label?: string, delivery?: 'caller'|'parent', agentOptions?: any, signal?: AbortSignal, artifacts?: any, promptBuilder?: (input:any)=>string}} options
   */
  constructor(options = {}) {
    if (!options.subagents || typeof options.subagents.startActivation !== 'function') throw new TypeError('DshSubagentEvaluator requires subagents.startActivation')
    if (!options.parent) throw new TypeError('DshSubagentEvaluator requires parent agent')
    this.id = options.id ?? 'dsh-subagent-evaluator'
    this.subagents = options.subagents
    this.parent = options.parent
    this.provider = options.provider ?? 'spawn'
    this.name = options.name
    this.label = options.label ?? 'cairnline-evaluator'
    this.delivery = options.delivery ?? 'caller'
    this.agentOptions = options.agentOptions
    this.signal = options.signal
    this.artifacts = options.artifacts ?? null
    this.promptBuilder = options.promptBuilder
    this.cwd = options.cwd
    this.cwdBuilder = options.cwdBuilder
  }

  _defaultPrompt({ missionId, task, attempt }) {
    return [
      `You are an independent Cairnline evaluator for mission ${missionId}, task ${task.id}.`,
      `Task goal: ${task.goal}`,
      `Worker attempt ${attempt.id} (epoch ${attempt.epoch}) output:`,
      JSON.stringify(attempt.output ?? null),
      `Worker handoff: ${JSON.stringify(attempt.handoff ?? null)}`,
      `Checkpoint: ${JSON.stringify(attempt.checkpoint ?? null)}`,
      'Judge whether the task goal is met. Return ONLY a JSON object: {"verdict":"pass"|"fail","evidence":[{"hash":"<evidence ref or artifact hash>"}],"reason":"..."}',
      'A pass must include at least one non-empty evidence hash. If you have no evidence, verdict must be fail.',
    ].join('\n')
  }

  async evaluate(input = {}) {
    if (!input.task || !input.attempt) throw new TypeError('DshSubagentEvaluator.evaluate requires task and attempt')
    const cwd = typeof this.cwdBuilder === 'function' ? await this.cwdBuilder(input) : (this.cwd ?? input.cwd)
    const prompt = this.promptBuilder ? this.promptBuilder({ ...input, cwd }) : this._defaultPrompt(input)
    const activation = await this.subagents.startActivation(activationRequest(this, prompt, cwd))
    try {
      if (activation.childId && input.runtime && typeof input.runtime.bindRoleSession === 'function' && input.missionId) {
        input.runtime.bindRoleSession(input.missionId, activation.childId, 'evaluation')
      }
      const result = await activation.result
      if (result?.stopReason && result.stopReason !== 'completed') throw subagentFailure(result, 'evaluator')
      const text = contentToText(result?.output)
      let parsed = result?.structured
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) parsed = parseJsonFromText(text)
      if (!parsed || !['pass', 'fail'].includes(parsed.verdict)) {
        const error = new Error('evaluator subagent did not return a valid verdict object')
        error.code = 'INVALID_EVALUATION'
        throw error
      }
      let evidence = Array.isArray(parsed.evidence) ? parsed.evidence.filter((item) => item && typeof item.hash === 'string' && item.hash.length > 0).map((item) => ({ ...item })) : []
      if (parsed.verdict === 'pass' && evidence.length === 0) {
        if (this.artifacts) {
          const artifact = this.artifacts.put(text || stableStringify(parsed), { mediaType: 'application/json' })
          evidence = [{ hash: artifact.ref, note: 'dsh-subagent evaluator output' }]
        } else {
          evidence = [{ hash: `sha256:${sha256Hex(text || stableStringify(parsed))}`, note: 'dsh-subagent evaluator output' }]
        }
      }
      return { verdict: parsed.verdict, evidence, reason: typeof parsed.reason === 'string' ? parsed.reason : '' }
    } finally {
      try { await activation.dispose?.() } catch { /* cleanup is best-effort after result capture */ }
    }
  }
}
