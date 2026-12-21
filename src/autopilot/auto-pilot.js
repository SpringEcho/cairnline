// SPDX-License-Identifier: MIT
// L1 Auto-Pilot: detect long tasks from the incoming user prompt, auto-create a
// durable MissionRuntime plan, and (assist mode) ask for one confirmation before
// arming/starting it. It never executes tools or spends model budget on its own.
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

const STRONG = ['长任务', '无人值守', '从头到尾', '持续做完', '全部做完', '全部完成', '完整实现', '端到端', '多阶段', '直到完成', '一口气', 'long task', 'unattended', 'end-to-end', 'until done', 'multi-stage']
const GENERAL = ['实现', '开发', '修复', '重构', '迁移', '升级', '优化', '设计', '集成', '并行', '批量', '文档', '测试', '验收', '阶段', 'benchmark', 'refactor', 'implement', 'migrate', 'upgrade', 'integrate', 'parallel', 'multi-file', 'verify']

export function detectLongTask(text) {
  const value = String(text ?? '').trim(); if (value.length < 24) return { detected: false, score: 0, signals: [] }
  const lower = value.toLowerCase(); const signals = []
  let score = 0
  for (const k of STRONG) if (lower.includes(k.toLowerCase())) { score += 3; signals.push(k) }
  for (const k of GENERAL) if (lower.includes(k.toLowerCase())) { score += 1; if (!signals.includes(k)) signals.push(k) }
  if (value.length >= 120) score += 2
  if (value.length >= 300) score += 2
  if (/[\n\r].*[\n\r]/.test(value)) score += 1
  const detected = score >= 4 && signals.length >= 2
  return { detected, score, signals: signals.slice(0, 8) }
}

export function buildAutoPlan(goal, { maxAttempts = 3, maxTokensIn = 200000, maxTokensOut = 40000, maxCostMicros = 5_000_000 } = {}) {
  const objective = String(goal ?? '').trim().slice(0, 4000)
  return {
    goal: objective,
    limits: { tokensIn: maxTokensIn, tokensOut: maxTokensOut, costMicros: maxCostMicros },
    tasks: [
      { id: 'analyze', goal: `Analyze the goal, inspect relevant files/tests, and write a concrete implementation plan with acceptance criteria. Goal: ${objective}`, deps: [], maxAttempts: 2 },
      { id: 'implement', goal: `Implement the planned change with minimal, verifiable edits. Goal: ${objective}`, deps: ['analyze'], maxAttempts },
      { id: 'verify', goal: `Run relevant checks/tests, inspect the diff and evidence, and report the verified result or failure. Goal: ${objective}`, deps: ['implement'], maxAttempts: 2 },
    ],
  }
}

function textOf(message) {
  if (!message) return ''
  const content = message.content ?? message.message?.content ?? message.data?.content ?? message.data?.message?.content
  if (typeof content === 'string') return content
  if (Array.isArray(content)) return content.map((b) => (typeof b === 'string' ? b : b?.type === 'text' ? String(b.text ?? '') : '')).join('\n')
  return typeof message.text === 'string' ? message.text : ''
}

function isUserPrompt(message) {
  if (!message) return false
  const kind = message.source?.kind ?? message.data?.source?.kind
  // Only real user prompts may trigger Auto-Pilot. Agent relay messages,
  // subagent settlements, tool results and plugin notices are not user intent.
  if (kind && kind !== 'user') return false
  const role = message.role ?? message.data?.role ?? (kind === 'user' ? 'user' : undefined)
  if (role && role !== 'user') return false
  return textOf(message).trim().length > 0
}

/** Build a schema-complete user message for agent.inject (must include id + role). */
export function buildAutoPilotInjection(notice, { idFactory } = {}) {
  const id = typeof idFactory === 'function' ? idFactory() : `autopilot-${crypto.randomUUID()}`
  return { id: String(id), role: 'user', source: { kind: 'cairnline-autopilot' }, content: [{ type: 'text', text: String(notice ?? '') }] }
}

export class AutoPilot {
  constructor({ dataDir, runtime, config = {}, clock = () => Date.now(), idFactory } = {}) {
    this.runtime = runtime; this.clock = clock; this.idFactory = idFactory; this.config = { mode: 'assist', ...config }
    this.file = path.join(dataDir, 'autopilot', 'state.json'); this.state = { pending: null, processed: [] }
    try { if (fs.existsSync(this.file)) { const raw = JSON.parse(fs.readFileSync(this.file, 'utf8')); this.state = { pending: raw.pending ?? null, processed: Array.isArray(raw.processed) ? raw.processed : [] } } } catch { /* corrupt state is treated as empty */ }
  }
  _save() { fs.mkdirSync(path.dirname(this.file), { recursive: true }); fs.writeFileSync(this.file, JSON.stringify({ ...this.state, updatedAt: new Date(this.clock()).toISOString() }, null, 2) + '\n', 'utf8') }
  _newId() { return this.idFactory ? this.idFactory() : `auto-${new Date(this.clock()).toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)}-${crypto.randomBytes(3).toString('hex')}` }
  _confirm(text) { const t = String(text ?? '').trim().toLowerCase(); return /^(确认执行|确认|开始执行|开始|执行|继续执行|yes|confirm|go ahead|start|proceed)(?:\s|$|[。.!！，,])/i.test(t) }
  describePlan(plan) { return plan.tasks.map((t, i) => `${i + 1}. ${t.id}: ${t.goal.split('. Goal:')[0]}${t.deps?.length ? ` (deps: ${t.deps.join(', ')})` : ''}`).join('\n') }
  observe(messages = [], { sessionId = 'unknown' } = {}) {
    if (this.config.mode === 'off') return { action: 'none' }
    const prompts = (Array.isArray(messages) ? messages : []).filter(isUserPrompt); if (!prompts.length) return { action: 'none' }
    const latest = prompts[prompts.length - 1]; const text = textOf(latest).trim(); const digest = crypto.createHash('sha256').update(text).digest('hex').slice(0, 16)
    if (this.state.processed.includes(digest)) return { action: 'none' }
    const pending = this.state.pending
    if (pending && pending.sessionId === sessionId && this._confirm(text)) {
      try {
        if (!this.runtime.getMission(pending.missionId)) { this.state.pending = null; this._save(); return { action: 'none' } }
        let m = this.runtime.getMission(pending.missionId)
        if (m.status === 'draft' || m.status === 'planned') m = this.runtime.armMission(pending.missionId, { expectedRevision: m.revision })
        if (m.status === 'armed' || m.status === 'ready') m = this.runtime.startMission(pending.missionId, { expectedRevision: m.revision })
        this.state.pending = null; this.state.processed.push(digest); if (this.state.processed.length > 50) this.state.processed = this.state.processed.slice(-50); this._save()
        return { action: 'started', missionId: pending.missionId, notice: `[Cairnline Auto-Pilot] Mission ${pending.missionId} confirmed and ${m.status}. Track with cairnline_workflow status; tasks remain pending until an execution driver/worker is attached.` }
      } catch (error) { this.state.pending = null; this._save(); return { action: 'error', notice: `[Cairnline Auto-Pilot] Could not start mission ${pending.missionId}: ${error?.message ?? error}` } }
    }
    if (pending) return { action: 'none' }
    const detection = detectLongTask(text); if (!detection.detected) return { action: 'none', detection }
    try {
      const missionId = this._newId(); const plan = buildAutoPlan(text, this.config); const mission = this.runtime.createMission({ id: missionId, goal: plan.goal, limits: plan.limits }); this.runtime.acceptPlan(missionId, { tasks: plan.tasks, expectedRevision: mission.revision })
      let mode = this.config.mode; let status = this.runtime.getMission(missionId).status
      if (mode === 'auto') { let m = this.runtime.getMission(missionId); if (m.status === 'draft' || m.status === 'planned') m = this.runtime.armMission(missionId, { expectedRevision: m.revision }); if (m.status === 'armed' || m.status === 'ready') m = this.runtime.startMission(missionId, { expectedRevision: m.revision }); status = m.status; this.state.pending = null } else { this.state.pending = { missionId, sessionId, goal: plan.goal.slice(0, 500), createdAt: new Date(this.clock()).toISOString() } }
      this.state.processed.push(digest); if (this.state.processed.length > 50) this.state.processed = this.state.processed.slice(-50); this._save()
      const summary = this.describePlan(plan)
      const notice = mode === 'auto' ? `[Cairnline Auto-Pilot — Auto]\nDetected a long task and auto-created mission ${missionId} (status=${status}).\nPlan:\n${summary}\nTasks remain pending until an execution driver/worker is attached.` : `[Cairnline Auto-Pilot — Assist]\nDetected a long task. Auto-created mission ${missionId} (status=${status}) with this plan:\n${summary}\nReply "确认执行" to arm/start this mission, or ignore this notice to continue the direct path without using the mission.`
      return { action: mode === 'auto' ? 'auto-started' : 'planned', missionId, plan, notice, detection }
    } catch (error) { return { action: 'error', notice: `[Cairnline Auto-Pilot] Failed to create mission plan: ${error?.message ?? error}` } }
  }
}
