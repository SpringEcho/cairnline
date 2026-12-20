// SPDX-License-Identifier: MIT
// M2 evaluator read-only tool isolation tests (ADR-0027).
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { apply } from '../src/index.js'
import { deniedToolsForAgent, DEFAULT_EVALUATOR_DENIED_TOOLS } from '../src/mission/workflow-authorization.js'

class FakeCtx {
  constructor(agents = []) { this.agents = agents; this.listeners = new Map(); this.effects = []; this.tools = { registered: [], register: (tool) => { this.tools.registered.push(tool); return () => {} }, getAll: () => this.tools.registered } }
  effect(fn) { const d = fn(); if (typeof d === 'function') this.effects.push(d); return d }
  dispose() { for (const d of this.effects.splice(0).reverse()) { try { d() } catch {} } }
  on(event, fn) { if (!this.listeners.has(event)) this.listeners.set(event, []); this.listeners.get(event).push(fn); return () => {} }
  get(name) { return name === 'agents' ? { list: () => this.agents } : undefined }
  tool(name) { const t = this.tools.registered.find((x) => x.name === name); if (!t) throw new Error(`tool ${name} not registered`); return t }
}
function makeAgent(id) {
  const filters = []
  const agent = { session: { id }, ctx: { tools: { restrict: (filter) => { const e = { filter }; filters.push(e); return () => { const i = filters.indexOf(e); if (i >= 0) filters.splice(i, 1) } } } } }
  return { agent, filters }
}
function tmp(prefix) { return fs.mkdtempSync(path.join(os.tmpdir(), `cairnline-eval-iso-${prefix}-`)) }
function cleanup(ctx, dir) { try { ctx.dispose() } catch {} try { fs.rmSync(dir, { recursive: true, force: true }) } catch {} }

test('deniedToolsForAgent returns default/custom deny set only for evaluation-bound sessions when authorization enabled', () => {
  const coordinator = { roleForSession: (sid) => ({ 'exec-1': 'execution', 'eval-1': 'evaluation' })[sid] ?? null }
  const base = { mission: { authorization: { enabled: true, operatorSessions: ['op-1'], allowedRoles: {}, evaluationDeniedTools: [...DEFAULT_EVALUATOR_DENIED_TOOLS] } } }
  assert.deepEqual(deniedToolsForAgent({ agent: { session: { id: 'eval-1' } }, config: base, coordinator }), [...DEFAULT_EVALUATOR_DENIED_TOOLS])
  assert.deepEqual(deniedToolsForAgent({ agent: { session: { id: 'exec-1' } }, config: base, coordinator }), [])
  assert.deepEqual(deniedToolsForAgent({ agent: { session: { id: 'op-1' } }, config: base, coordinator }), [])
  assert.deepEqual(deniedToolsForAgent({ agent: { session: { id: 'guest-1' } }, config: base, coordinator }), [])
  // Custom list replaces the defaults; explicit empty list disables the role deny.
  const custom = { mission: { authorization: { enabled: true, evaluationDeniedTools: ['write'] } } }
  assert.deepEqual(deniedToolsForAgent({ agent: { session: { id: 'eval-1' } }, config: custom, coordinator }), ['write'])
  const empty = { mission: { authorization: { enabled: true, evaluationDeniedTools: [] } } }
  assert.deepEqual(deniedToolsForAgent({ agent: { session: { id: 'eval-1' } }, config: empty, coordinator }), [])
  // Disabled authorization never denies.
  const disabled = { mission: { authorization: { enabled: false, evaluationDeniedTools: ['write'] } } }
  assert.deepEqual(deniedToolsForAgent({ agent: { session: { id: 'eval-1' } }, config: disabled, coordinator }), [])
  // Default config (no explicit key) uses DEFAULT_EVALUATOR_DENIED_TOOLS when enabled.
  const noKey = { mission: { authorization: { enabled: true } } }
  assert.deepEqual(deniedToolsForAgent({ agent: { session: { id: 'eval-1' } }, config: noKey, coordinator }), [...DEFAULT_EVALUATOR_DENIED_TOOLS])
})

test('binding a session as evaluation refreshes DshToolExposure and denies mutating tools + cairnline_mission, leaving read and other roles untouched', async () => {
  const dir = tmp('plugin')
  const op = makeAgent('op-1'); const evalA = makeAgent('eval-1'); const execA = makeAgent('exec-1')
  const ctx = new FakeCtx([op.agent, evalA.agent, execA.agent])
  try {
    ctx.tools.register({ name: 'read', description: 'Read a file' })
    ctx.tools.register({ name: 'write', description: 'Write a file' })
    ctx.tools.register({ name: 'pwsh', description: 'Run PowerShell' })
    apply(ctx, {
      dataDir: dir, policy: { ssrfResolveDns: false }, context: { progressiveTools: true, coreTools: ['read', 'write', 'pwsh'] },
      mission: { authorization: { enabled: true, operatorSessions: ['op-1'], allowedRoles: {} } },
    })
    // Core/own tools only => no progressive or role deny before any binding.
    assert.equal(op.filters.length, 0); assert.equal(evalA.filters.length, 0); assert.equal(execA.filters.length, 0)
    const wf = ctx.tool('cairnline_workflow'); const mt = ctx.tool('cairnline_mission')
    const created = await wf.execute({ action: 'create', missionId: 'm1', goal: 'iso' }, { agent: op.agent })
    assert.match(created.summary, /status=draft/)
    // Binding eval-1 triggers missionCoordinator.onChange -> exposure.refreshAll.
    const boundEval = await mt.execute({ action: 'bind', missionId: 'm1', sessionId: 'eval-1', role: 'evaluation' }, { agent: op.agent })
    assert.match(boundEval.summary, /bound session:eval-1 \(evaluation\)/)
    assert.equal(evalA.filters.length, 1, 'evaluation agent gets a restriction immediately after bind')
    const denyEval = evalA.filters[0].filter.deny
    assert.ok(denyEval.includes('write') && denyEval.includes('pwsh') && denyEval.includes('cairnline_mission'))
    assert.ok(!denyEval.includes('read'), 'read stays allowed for evaluator')
    assert.ok(!denyEval.includes('cairnline_workflow'), 'evaluation action is still routed through workflow ACL')
    assert.equal(op.filters.length, 0, 'operator keeps full core tools')
    assert.equal(execA.filters.length, 0, 'unbound exec session not denied yet')
    // Binding exec-1 as execution does not trigger the read-only deny set.
    const boundExec = await mt.execute({ action: 'bind', missionId: 'm1', sessionId: 'exec-1', role: 'execution' }, { agent: op.agent })
    assert.match(boundExec.summary, /bound session:exec-1 \(execution\)/)
    assert.equal(execA.filters.length, 0)
    assert.equal(evalA.filters.length, 1)
    assert.deepEqual(evalA.filters[0].filter.deny, denyEval, 'evaluation restriction signature unchanged after unrelated bind')
  } finally { cleanup(ctx, dir) }
})

test('authorization disabled leaves evaluation-bound sessions with full tool visibility', async () => {
  const dir = tmp('disabled')
  const evalA = makeAgent('eval-1'); const ctx = new FakeCtx([evalA.agent])
  try {
    ctx.tools.register({ name: 'read', description: 'Read a file' })
    ctx.tools.register({ name: 'write', description: 'Write a file' })
    ctx.tools.register({ name: 'pwsh', description: 'Run PowerShell' })
    apply(ctx, { dataDir: dir, policy: { ssrfResolveDns: false }, context: { progressiveTools: true, coreTools: ['read', 'write', 'pwsh'] }, mission: { authorization: { enabled: false } } })
    await ctx.tool('cairnline_mission').execute({ action: 'bind', missionId: 'm1', sessionId: 'eval-1', role: 'evaluation' }, { agent: { session: { id: 'op' } } })
    assert.equal(evalA.filters.length, 0)
  } finally { cleanup(ctx, dir) }
})
