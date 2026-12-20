// SPDX-License-Identifier: MIT
// M2 workflow-tool authorization tests (ADR-0026).
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { apply } from '../src/index.js'
import { authorizeWorkflowAction, workflowCallerRole } from '../src/mission/workflow-authorization.js'

class FakeCtx {
  constructor(agents = []) { this.agents = agents; this.listeners = new Map(); this.effects = []; this.tools = { registered: [], register: (tool) => { this.tools.registered.push(tool); return () => {} }, getAll: () => this.tools.registered } }
  effect(fn) { const d = fn(); if (typeof d === 'function') this.effects.push(d); return d }
  dispose() { for (const d of this.effects.splice(0).reverse()) { try { d() } catch {} } }
  on(event, fn) { if (!this.listeners.has(event)) this.listeners.set(event, []); this.listeners.get(event).push(fn); return () => {} }
  get(name) { return name === 'agents' ? { list: () => this.agents } : undefined }
  tool(name) { const t = this.tools.registered.find((x) => x.name === name); if (!t) throw new Error(`tool ${name} not registered`); return t }
}
function tmp(prefix) { return fs.mkdtempSync(path.join(os.tmpdir(), `cairnline-workflow-auth-${prefix}-`)) }
function cleanup(ctx, dir) { try { ctx.dispose() } catch {} try { fs.rmSync(dir, { recursive: true, force: true }) } catch {} }
const execOf = (sessionId) => ({ agent: { session: { id: sessionId } } })

test('authorizeWorkflowAction resolves roles, supports custom allowedRoles, and is permissive when disabled', () => {
  const coordinator = { roleForSession: (sid) => ({ 'exec-1': 'execution', 'eval-1': 'evaluation' })[sid] ?? null }
  const config = { mission: { authorization: { enabled: true, operatorSessions: ['op-1'], allowedRoles: {} } } }
  assert.equal(workflowCallerRole({ exec: execOf('op-1'), coordinator, authorization: config.mission.authorization }), 'operator')
  assert.equal(workflowCallerRole({ exec: execOf('guest-1'), coordinator, authorization: config.mission.authorization }), 'guest')
  assert.equal(workflowCallerRole({ exec: execOf('exec-1'), coordinator, authorization: config.mission.authorization }), 'execution')
  assert.equal(authorizeWorkflowAction({ action: 'create', exec: execOf('op-1'), config, coordinator }).allowed, true)
  assert.equal(authorizeWorkflowAction({ action: 'create', exec: execOf('exec-1'), config, coordinator }).allowed, false)
  assert.equal(authorizeWorkflowAction({ action: 'evaluate', exec: execOf('eval-1'), config, coordinator }).allowed, true)
  assert.equal(authorizeWorkflowAction({ action: 'claim', exec: execOf('eval-1'), config, coordinator }).allowed, false)
  assert.equal(authorizeWorkflowAction({ action: 'status', exec: execOf('guest-1'), config, coordinator }).allowed, true)
  assert.equal(authorizeWorkflowAction({ action: 'create', exec: execOf('guest-1'), config, coordinator }).allowed, false)
  // allowedRoles overrides defaults per action.
  const custom = { mission: { authorization: { enabled: true, operatorSessions: ['op-1'], allowedRoles: { evaluate: ['operator', 'execution'] } } } }
  assert.equal(authorizeWorkflowAction({ action: 'evaluate', exec: execOf('exec-1'), config: custom, coordinator }).allowed, true)
  assert.equal(authorizeWorkflowAction({ action: 'claim', exec: execOf('eval-1'), config: custom, coordinator }).allowed, false)
  // Disabled authorization preserves old unrestricted behavior for any session.
  assert.deepEqual(authorizeWorkflowAction({ action: 'cancel', exec: execOf('unknown'), config: { mission: { authorization: { enabled: false } } }, coordinator }), { allowed: true, role: 'unrestricted', reason: 'authorization disabled' })
  // When operatorSessions is empty, unbound sessions act as operator (single-operator compatibility).
  const openOps = { mission: { authorization: { enabled: true, operatorSessions: [], allowedRoles: {} } } }
  assert.equal(authorizeWorkflowAction({ action: 'create', exec: execOf('any-unbound'), config: openOps, coordinator }).role, 'operator')
})

test('enabled authorization: operator controls lifecycle, execution session can submit only, evaluation session can evaluate only', async () => {
  const dir = tmp('roles')
  const ctx = new FakeCtx([])
  try {
    apply(ctx, { dataDir: dir, context: { progressiveTools: false }, policy: { ssrfResolveDns: false }, budget: { defaultLimit: { tokensIn: 100000, tokensOut: 1000, toolCalls: 100 }, defaultMaxOutputTokens: 100 }, mission: { authorization: { enabled: true, operatorSessions: ['op-1'], allowedRoles: {} } } })
    const wf = ctx.tool('cairnline_workflow'); const mt = ctx.tool('cairnline_mission')
    const op = execOf('op-1'); const exec1 = execOf('exec-1'); const eval1 = execOf('eval-1'); const guest = execOf('guest-1')
    const call = (args, exec) => wf.execute(args, exec); const revOf = (s) => Number((s.match(/revision=(\d+)/) ?? [])[1])
    let r = await call({ action: 'create', missionId: 'm1', goal: 'auth' }, op)
    r = await call({ action: 'plan', missionId: 'm1', tasks: [{ id: 'a', goal: 'work', maxAttempts: 1 }] }, op)
    r = await call({ action: 'arm', missionId: 'm1', expectedRevision: revOf(r.summary) }, op)
    r = await call({ action: 'start', missionId: 'm1', expectedRevision: revOf(r.summary) }, op)
    r = await call({ action: 'claim', missionId: 'm1', taskId: 'a', sessionId: 'exec-1' }, op)
    const m = r.summary.match(/attempt=(\S+) epoch=(\d+) session=(\S+)/)
    assert.ok(m); const attemptId = m[1]; const epoch = Number(m[2])
    // execution session: status/submit allowed; evaluate/create/cancel forbidden.
    assert.match((await call({ action: 'status', missionId: 'm1' }, exec1)).summary, /status=running/)
    await assert.rejects(() => call({ action: 'evaluate', missionId: 'm1', taskId: 'a', attemptId, epoch, verdict: 'pass', evidence: [{ hash: 'h' }] }, exec1), (e) => e.code === 'CAIRNLINE_WORKFLOW_FORBIDDEN')
    await assert.rejects(() => call({ action: 'cancel', missionId: 'm1', expectedRevision: 1 }, exec1), (e) => e.code === 'CAIRNLINE_WORKFLOW_FORBIDDEN')
    await assert.rejects(() => call({ action: 'create', missionId: 'm2', goal: 'x' }, exec1), (e) => e.code === 'CAIRNLINE_WORKFLOW_FORBIDDEN')
    r = await call({ action: 'submit', missionId: 'm1', attemptId, epoch, output: { ok: true } }, exec1)
    assert.match(r.summary, /submitted attempt=/)
    // Bind evaluator session role; evaluation allowed, claim/cancel/create forbidden.
    r = await mt.execute({ action: 'bind', missionId: 'm1', sessionId: 'eval-1', role: 'evaluation' }, op)
    assert.match(r.summary, /bound session:eval-1 \(evaluation\)/)
    await assert.rejects(() => call({ action: 'claim', missionId: 'm1', taskId: 'a', sessionId: 'eval-1' }, eval1), (e) => e.code === 'CAIRNLINE_WORKFLOW_FORBIDDEN')
    await assert.rejects(() => call({ action: 'cancel', missionId: 'm1', expectedRevision: 1 }, eval1), (e) => e.code === 'CAIRNLINE_WORKFLOW_FORBIDDEN')
    r = await call({ action: 'evaluate', missionId: 'm1', taskId: 'a', attemptId, epoch, verdict: 'pass', evidence: [{ hash: 'sha256:auth' }] }, eval1)
    assert.match(r.summary, /verdict=pass/)
    assert.match((await call({ action: 'status', missionId: 'm1' }, eval1)).summary, /status=completed/)
    // Unlisted unbound guest can only list/status.
    await assert.rejects(() => call({ action: 'create', missionId: 'm-guest', goal: 'x' }, guest), (e) => e.code === 'CAIRNLINE_WORKFLOW_FORBIDDEN')
    assert.match((await call({ action: 'list' }, guest)).summary, /m1:completed/)
    assert.match((await call({ action: 'status', missionId: 'm1' }, guest)).summary, /status=completed/)
  } finally { cleanup(ctx, dir) }
})

test('enabled authorization with no operatorSessions keeps unbound sessions as operators but still restricts bound execution/evaluation sessions', async () => {
  const dir = tmp('open-ops')
  const ctx = new FakeCtx([])
  try {
    apply(ctx, { dataDir: dir, context: { progressiveTools: false }, policy: { ssrfResolveDns: false }, mission: { authorization: { enabled: true, operatorSessions: [], allowedRoles: {} } } })
    const wf = ctx.tool('cairnline_workflow'); const op = execOf('any-unbound'); const eval1 = execOf('eval-1')
    let r = await wf.execute({ action: 'create', missionId: 'm-open', goal: 'x' }, op)
    assert.match(r.summary, /status=draft/)
    r = await ctx.tool('cairnline_mission').execute({ action: 'bind', missionId: 'm-open', sessionId: 'eval-1', role: 'evaluation' }, op)
    await assert.rejects(() => wf.execute({ action: 'cancel', missionId: 'm-open', expectedRevision: 1 }, eval1), (e) => e.code === 'CAIRNLINE_WORKFLOW_FORBIDDEN')
    assert.match((await wf.execute({ action: 'status', missionId: 'm-open' }, eval1)).summary, /status=draft/)
  } finally { cleanup(ctx, dir) }
})
