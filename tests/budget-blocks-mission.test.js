// SPDX-License-Identifier: MIT
// M2 budget exhaustion → mission blocked(reason) tests (ADR-0024).
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MissionRuntime } from '../src/mission/runtime.js'
import { apply } from '../src/index.js'

class FakeCtx {
  constructor(agents = []) { this.agents = agents; this.listeners = new Map(); this.effects = []; this.tools = { registered: [], register: (tool) => { this.tools.registered.push(tool); return () => {} }, getAll: () => this.tools.registered } }
  effect(fn) { const d = fn(); if (typeof d === 'function') this.effects.push(d); return d }
  dispose() { for (const d of this.effects.splice(0).reverse()) { try { d() } catch {} } }
  on(event, fn) { if (!this.listeners.has(event)) this.listeners.set(event, []); this.listeners.get(event).push(fn); return () => {} }
  get(name) { return name === 'agents' ? { list: () => this.agents } : undefined }
  tool(name) { const t = this.tools.registered.find((x) => x.name === name); if (!t) throw new Error(`tool ${name} not registered`); return t }
}
function makeAgent(id) { return { session: { id }, ctx: { tools: { restrict: () => () => {} } } } }
function tmp(prefix) { return fs.mkdtempSync(path.join(os.tmpdir(), `cairnline-budget-block-${prefix}-`)) }
function cleanup(ctx, dir) { try { ctx.dispose() } catch {} try { fs.rmSync(dir, { recursive: true, force: true }) } catch {} }
async function setupPlugin(dir, mode = 'enforce') {
  const agent = makeAgent('sess-budget-test'); const ctx = new FakeCtx([agent])
  apply(ctx, {
    dataDir: dir, context: { progressiveTools: false }, policy: { ssrfResolveDns: false },
    budget: { mode, roleBudgets: { enabled: true, executionShare: 0.85, evaluationShare: 0.15 }, defaultLimit: { tokensIn: 100000, tokensOut: 100000, toolCalls: 100 }, defaultMaxOutputTokens: 100 },
  })
  const wf = ctx.tool('cairnline_workflow'); const missionTool = ctx.tool('cairnline_mission')
  const call = (args) => wf.execute(args, { agent }); const revOf = (s) => Number((s.match(/revision=(\d+)/) ?? [])[1])
  const start = async (missionId, limits) => {
    let r = await call({ action: 'create', missionId, goal: 'budget test', limits })
    r = await call({ action: 'plan', missionId, tasks: [{ id: 'a', goal: 'work', maxAttempts: 1 }] })
    r = await call({ action: 'arm', missionId, expectedRevision: revOf(r.summary) })
    r = await call({ action: 'start', missionId, expectedRevision: revOf(r.summary) })
  }
  return { ctx, agent, wf, missionTool, call, revOf, start }
}
const longMessage = (chars) => [{ role: 'user', content: 'a'.repeat(chars) }]

test('blockMissionForBudget marks running mission blocked with reason/details, persists, and resume clears it', (t) => {
  const dir = tmp('runtime'); const file = path.join(dir, 'events.jsonl')
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const rt = new MissionRuntime({ file, clock: () => 1000 })
  rt.createMission({ id: 'm1', goal: 'budget block' }); rt.acceptPlan('m1', { tasks: [{ id: 'a', goal: 'x' }] })
  rt.armMission('m1', { expectedRevision: rt.getMission('m1').revision }); rt.startMission('m1', { expectedRevision: rt.getMission('m1').revision })
  const blocked = rt.blockMissionForBudget('m1', { reason: 'evaluator-budget-exhausted', details: { bucket: 'tokensIn', scopeAccountId: 'mission:m1:evaluation' } })
  assert.equal(blocked.status, 'blocked'); assert.equal(blocked.blockedReason, 'evaluator-budget-exhausted')
  assert.deepEqual(blocked.blockedDetails, { bucket: 'tokensIn', scopeAccountId: 'mission:m1:evaluation' })
  // Persisted and restored from JSONL.
  const reopened = new MissionRuntime({ file, clock: () => 1000 })
  assert.equal(reopened.getMission('m1').status, 'blocked'); assert.equal(reopened.getMission('m1').blockedReason, 'evaluator-budget-exhausted')
  assert.equal(reopened.blockMissionForBudget('m1', { reason: 'budget-exhausted' }).blockedReason, 'evaluator-budget-exhausted', 'already blocked stays with first reason')
  const resumed = reopened.resumeMission('m1', { expectedRevision: reopened.getMission('m1').revision })
  assert.equal(resumed.status, 'running'); assert.equal(resumed.blockedReason, null); assert.equal(resumed.blockedDetails, null)
  reopened.cancelMission('m1', { expectedRevision: reopened.getMission('m1').revision })
  assert.equal(reopened.blockMissionForBudget('m1', { reason: 'budget-exhausted' }).status, 'cancelled', 'terminal mission not blocked')
  assert.equal(reopened.blockMissionForBudget('missing', { reason: 'budget-exhausted' }), null)
})

test('enforce mode: evaluation role reservation denial blocks mission with evaluator-budget-exhausted and still throws budget error', async () => {
  const dir = tmp('eval')
  const h = await setupPlugin(dir, 'enforce')
  try {
    await h.start('m-eval', { tokensIn: 1000, tokensOut: 20000 })
    const bound = await h.missionTool.execute({ action: 'bind', missionId: 'm-eval', sessionId: 'eval-stream', role: 'evaluation' }, { agent: h.agent })
    assert.match(bound.summary, /mission:eval-stream.*evaluation|bound session:eval-stream \(evaluation\)/)
    const [stream] = h.ctx.listeners.get('llm/stream')
    assert.throws(() => stream({ provider: 'p', model: 'm', sessionId: 'eval-stream', purpose: 'conversation', messages: longMessage(1000) }, () => (async function* () {})()), (e) => e.code === 'CAIRNLINE_BUDGET_EXHAUSTED')
    const status = await h.call({ action: 'status', missionId: 'm-eval' })
    assert.match(status.summary, /status=blocked blockedReason=evaluator-budget-exhausted/)
    const events = fs.readFileSync(path.join(dir, 'mission', 'events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    const blockEvent = events.find((e) => e.type === 'mission.blocked')
    assert.ok(blockEvent); assert.equal(blockEvent.data.reason, 'evaluator-budget-exhausted'); assert.equal(blockEvent.data.details.scopeAccountId, 'mission:m-eval:evaluation')
    assert.equal(blockEvent.data.details.bucket, 'tokensIn'); assert.equal(blockEvent.data.details.sessionId, 'eval-stream')
  } finally { cleanup(h.ctx, dir) }
})

test('enforce mode: execution role reservation denial blocks mission with budget-exhausted', async () => {
  const dir = tmp('exec')
  const h = await setupPlugin(dir, 'enforce')
  try {
    await h.start('m-exec', { tokensIn: 1000, tokensOut: 20000 })
    await h.missionTool.execute({ action: 'bind', missionId: 'm-exec', sessionId: 'exec-stream', role: 'execution' }, { agent: h.agent })
    const [stream] = h.ctx.listeners.get('llm/stream')
    // Execution tokensIn cap is 850; ~4000 ASCII chars estimate ~1000 tokens.
    assert.throws(() => stream({ provider: 'p', model: 'm', sessionId: 'exec-stream', purpose: 'conversation', messages: longMessage(4000) }, () => (async function* () {})()), (e) => e.code === 'CAIRNLINE_BUDGET_EXHAUSTED')
    const status = await h.call({ action: 'status', missionId: 'm-exec' })
    assert.match(status.summary, /status=blocked blockedReason=budget-exhausted/)
    const events = fs.readFileSync(path.join(dir, 'mission', 'events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    const blockEvent = events.find((e) => e.type === 'mission.blocked')
    assert.equal(blockEvent.data.reason, 'budget-exhausted'); assert.equal(blockEvent.data.details.scopeAccountId, 'mission:m-exec:execution')
  } finally { cleanup(h.ctx, dir) }
})

test('advisory mode: over-limit evaluation stream is recorded but mission is not blocked', async () => {
  const dir = tmp('advisory')
  const h = await setupPlugin(dir, 'advisory')
  try {
    await h.start('m-adv', { tokensIn: 1000, tokensOut: 20000 })
    await h.missionTool.execute({ action: 'bind', missionId: 'm-adv', sessionId: 'eval-adv', role: 'evaluation' }, { agent: h.agent })
    const [stream] = h.ctx.listeners.get('llm/stream')
    // In advisory mode reserve never denies; consuming the iterable should succeed.
    const iterable = stream({ provider: 'p', model: 'm', sessionId: 'eval-adv', purpose: 'conversation', messages: longMessage(1000) }, () => (async function* () { yield { type: 'usage', usage: { inputTokens: 300, outputTokens: 5 } } })())
    const chunks = []
    for await (const c of iterable) chunks.push(c.type)
    assert.deepEqual(chunks, ['usage'])
    const status = await h.call({ action: 'status', missionId: 'm-adv' })
    assert.match(status.summary, /status=running/)
    assert.doesNotMatch(status.summary, /blockedReason=/)
  } finally { cleanup(h.ctx, dir) }
})
