// SPDX-License-Identifier: MIT
// M2 basic read-only mission dashboard tests (ADR-0030).
import test from 'node:test'
import assert from 'node:assert/strict'
import { MissionRuntime } from '../src/mission/runtime.js'
import { BudgetLedger } from '../src/budget/ledger.js'
import { buildDashboardState, renderDashboardHtml, createDashboardServer } from '../src/ui/dashboard.js'

function makeCompletedMission(goal = 'dashboard goal') {
  const rt = new MissionRuntime({ clock: () => 1000 })
  rt.createMission({ id: 'm1', goal })
  rt.acceptPlan('m1', { tasks: [{ id: 'a', goal: 'work', maxAttempts: 1 }] })
  rt.armMission('m1', { expectedRevision: rt.getMission('m1').revision }); rt.startMission('m1', { expectedRevision: rt.getMission('m1').revision })
  const attempt = rt.claimTask('a', { workerId: 'w', sessionId: 's' })
  rt.submitAttempt(attempt.id, { epoch: attempt.epoch, output: { ok: true } })
  rt.recordEvaluation('a', { attemptId: attempt.id, epoch: attempt.epoch, verdict: 'pass', evidence: [{ hash: 'sha256:feed' }] })
  return rt
}

test('buildDashboardState projects missions/tasks/attempts/evaluations and ledger accounts', () => {
  const rt = makeCompletedMission('ship it')
  const ledger = new BudgetLedger(); ledger.openAccount('mission:m1:total', { limits: { tokensIn: 1000, tokensOut: 500 } })
  const state = buildDashboardState({ runtime: rt, ledger, now: 4242 })
  assert.equal(state.generatedAt, 4242)
  assert.deepEqual(state.counts, { missions: 1, running: 0, blocked: 0, completed: 1, failed: 0 })
  assert.equal(state.missions[0].id, 'm1'); assert.equal(state.missions[0].goal, 'ship it'); assert.equal(state.missions[0].status, 'completed')
  assert.equal(state.missions[0].tasks[0].status, 'done'); assert.equal(state.missions[0].attempts[0].status, 'settled'); assert.equal(state.missions[0].attempts[0].sessionId, 's')
  assert.equal(state.missions[0].evaluations[0].verdict, 'pass'); assert.equal(state.missions[0].evaluations[0].evaluatorId, 'evaluator')
  assert.deepEqual(state.accounts.map((a) => a.id), ['mission:m1:total']); assert.equal(state.accounts[0].limits.tokensIn, 1000)
})

test('renderDashboardHtml escapes user-controlled mission content and renders counts, tables and no external scripts', () => {
  const rt = new MissionRuntime({ clock: () => 1000 })
  rt.createMission({ id: 'm<x>', goal: '<script>alert("x")</script> & "quoted"' })
  const ledger = new BudgetLedger(); ledger.openAccount('mission:m<x>:total', { limits: { tokensIn: 10, tokensOut: 20 } })
  const state = buildDashboardState({ runtime: rt, ledger, now: 2000 })
  const html = renderDashboardHtml(state)
  assert.ok(html.includes('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &quot;quoted&quot;'))
  assert.ok(!html.includes('<script>alert'), 'raw script tag must not be emitted')
  assert.ok(html.includes('&lt;strong&gt;') === false)
  assert.ok(html.includes('<h1>Cairnline Mission Dashboard</h1>'))
  assert.ok(html.includes('auto-refresh 5s')); assert.ok(html.includes('/api/state'))
  assert.ok(html.includes('mission:m&lt;x&gt;:total'))
  assert.ok(html.includes('Draft') === false) // status is lowercase 'draft' before create? mission draft
  assert.ok(html.includes('draft'))
  assert.ok(!/<script[\s>]/i.test(html.replace('&lt;script&gt;', '')), 'no executable script tags')
})

test('createDashboardServer serves read-only HTML/JSON, rejects writes and unknown paths, and closes cleanly', async () => {
  const rt = makeCompletedMission('http goal')
  const ledger = new BudgetLedger(); ledger.openAccount('mission:m1:total', { limits: { tokensIn: 1000 } })
  const dashboard = await createDashboardServer({ runtime: rt, ledger, port: 0, now: () => 9000 })
  try {
    assert.match(dashboard.url, /^http:\/\/127\.0\.0\.1:\d+$/)
    const json = await fetch(`${dashboard.url}/api/state`)
    assert.equal(json.status, 200); assert.match(json.headers.get('content-type'), /application\/json/)
    const body = await json.json(); assert.equal(body.generatedAt, 9000); assert.equal(body.missions[0].status, 'completed')
    const html = await fetch(`${dashboard.url}/`)
    assert.equal(html.status, 200); assert.match(html.headers.get('content-type'), /text\/html/)
    const text = await html.text(); assert.ok(text.includes('http goal')); assert.ok(text.includes('mission:m1:total'))
    assert.equal((await fetch(`${dashboard.url}/nope`)).status, 404)
    const write = await fetch(`${dashboard.url}/api/state`, { method: 'POST', body: '{}' })
    assert.equal(write.status, 405); assert.match(write.headers.get('allow'), /GET/)
    const empty = await createDashboardServer({ runtime: new MissionRuntime({ clock: () => 1000 }), port: 0 })
    try {
      const emptyState = await (await fetch(`${empty.url}/api/state`)).json()
      assert.equal(emptyState.missions.length, 0); assert.equal(emptyState.accounts.length, 0)
    } finally { await empty.close() }
  } finally { await dashboard.close() }
})
