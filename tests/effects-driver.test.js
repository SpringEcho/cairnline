// SPDX-License-Identifier: MIT
// M2 Effect Ledger + MissionDriver tests (ADR-0017).
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EffectLedger, runToolEffect } from '../src/mission/effect-ledger.js'
import { MissionRuntime } from '../src/mission/runtime.js'
import { MissionDriver, FunctionWorkerAdapter, FunctionEvaluator } from '../src/mission/driver.js'

function tempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `cairnline-effects-${prefix}-`))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('effect ledger records intent/commit/fail/unknown/compensate with idempotent replay', () => {
  let now = 1000
  const ledger = new EffectLedger({ clock: () => now })
  const intent = ledger.beginIntent({ missionId: 'm1', taskId: 'a', attemptId: 'att-1', tool: 'http.post', argsDigest: { amount: 5 }, sideEffect: 'non-idempotent', toolCallId: 'call-1' })
  assert.equal(intent.replayed, false)
  assert.equal(intent.effect.status, 'intent')
  const replay = ledger.beginIntent({ missionId: 'm1', taskId: 'a', attemptId: 'att-1', tool: 'http.post', argsDigest: { amount: 5 }, sideEffect: 'non-idempotent', toolCallId: 'call-1' })
  assert.equal(replay.replayed, true)
  assert.equal(replay.effect.id, intent.effect.id)
  now += 10
  const committed = ledger.commit(intent.effect.id, { externalRef: 'order-42', resultDigest: 'sha256:ok' })
  assert.equal(committed.status, 'committed')
  assert.equal(committed.externalRef, 'order-42')
  // Replaying a committed intent still returns the same committed effect.
  assert.equal(ledger.beginIntent({ missionId: 'm1', taskId: 'a', attemptId: 'att-1', tool: 'http.post', argsDigest: { amount: 5 }, sideEffect: 'non-idempotent', toolCallId: 'call-1' }).effect.status, 'committed')
  assert.throws(() => ledger.fail(intent.effect.id, { reason: 'too late' }), (e) => e.code === 'INVALID_STATE')
  // fail -> unknown -> compensate
  const second = ledger.beginIntent({ missionId: 'm1', attemptId: 'att-1', tool: 'mail.send', sideEffect: 'non-idempotent', toolCallId: 'call-2' }).effect
  assert.throws(() => ledger.compensate(second.id), (e) => e.code === 'INVALID_STATE')
  ledger.fail(second.id, { reason: 'timeout' })
  ledger.markUnknown(second.id, { reason: 'delivery unknown' })
  assert.equal(ledger.get(second.id).status, 'unknown')
  ledger.compensate(second.id, { reason: 'manual rollback' })
  assert.equal(ledger.get(second.id).status, 'compensated')
  assert.throws(() => ledger.commit(second.id), (e) => e.code === 'INVALID_STATE')
  assert.equal(ledger.list({ missionId: 'm1' }).length, 2)
  assert.equal(ledger.list({ status: 'committed' }).length, 1)
})

test('effect ledger persists across reload through its own or a shared JSONL log', (t) => {
  const dir = tempDir(t, 'persist')
  const file = path.join(dir, 'events.jsonl')
  const first = new EffectLedger({ file })
  const intent = first.beginIntent({ missionId: 'm1', attemptId: 'att-1', tool: 'charge', sideEffect: 'idempotent', toolCallId: 'c1' }).effect
  first.commit(intent.id, { externalRef: 'receipt-1' })
  const reopened = new EffectLedger({ file })
  assert.equal(reopened.get(intent.id).status, 'committed')
  assert.equal(reopened.get(intent.id).externalRef, 'receipt-1')
})

test('runToolEffect is intent-first, does not re-execute a replayed commit, and refuses unknown retries', async () => {
  const ledger = new EffectLedger({ clock: () => 5000 })
  let executions = 0
  const meta = { missionId: 'm1', attemptId: 'att-1', tool: 'charge', argsDigest: { amount: 9 }, sideEffect: 'idempotent', toolCallId: 'c1' }
  const first = await runToolEffect(ledger, meta, async () => { executions++; return { receipt: 'r-1', amount: 9 } }, (result) => ({ externalRef: result.receipt }))
  assert.equal(executions, 1)
  assert.equal(first.replayed, false)
  assert.equal(first.effect.status, 'committed')
  assert.equal(first.effect.externalRef, 'r-1')
  assert.match(first.effect.resultDigest, /^[a-f0-9]{64}$/)
  const replay = await runToolEffect(ledger, meta, async () => { executions++; return { receipt: 'r-2' } })
  assert.equal(executions, 1, 'committed idempotent key is not executed again')
  assert.equal(replay.replayed, true)
  assert.equal(replay.result, undefined)
  // A body exception is recorded as a known failed effect and rethrown.
  const failing = { ...meta, toolCallId: 'c2' }
  await assert.rejects(() => runToolEffect(ledger, failing, async () => { throw new Error('gateway 500') }), /gateway 500/)
  const failedEffect = ledger.list({ attemptId: 'att-1', status: 'failed' })
  assert.equal(failedEffect.length, 1)
  assert.match(failedEffect[0].reason, /gateway 500/)
  // An unknown non-idempotent effect refuses automatic replay.
  const unknownMeta = { missionId: 'm1', attemptId: 'att-1', tool: 'mail.send', sideEffect: 'non-idempotent', toolCallId: 'c3' }
  const unknown = ledger.beginIntent(unknownMeta).effect
  ledger.markUnknown(unknown.id, { reason: 'crash window' })
  let ran = false
  await assert.rejects(() => runToolEffect(ledger, unknownMeta, async () => { ran = true; return {} }), (e) => e.code === 'EFFECT_UNKNOWN')
  assert.equal(ran, false)
})

test('orphan recovery marks non-idempotent pending intents unknown, keeps idempotent intents retryable, and persists', (t) => {
  const dir = tempDir(t, 'orphan')
  const file = path.join(dir, 'events.jsonl')
  let now = 9_000_000
  const rt = new MissionRuntime({ file, clock: () => now, leaseTtlMs: 500 })
  rt.createMission({ id: 'm1', goal: 'effects' })
  rt.acceptPlan('m1', { tasks: [{ id: 'a', goal: 'work', maxAttempts: 2 }] })
  rt.armMission('m1', { expectedRevision: rt.getMission('m1').revision })
  rt.startMission('m1', { expectedRevision: rt.getMission('m1').revision })
  const attempt = rt.claimTask('a', { workerId: 'w' })
  const nonIdem = rt.effects.beginIntent({ missionId: 'm1', taskId: 'a', attemptId: attempt.id, tool: 'pay', sideEffect: 'non-idempotent', toolCallId: 'c1' }).effect
  const idem = rt.effects.beginIntent({ missionId: 'm1', taskId: 'a', attemptId: attempt.id, tool: 'fetch', sideEffect: 'idempotent', toolCallId: 'c2' }).effect
  const done = rt.effects.beginIntent({ missionId: 'm1', taskId: 'a', attemptId: attempt.id, tool: 'write', sideEffect: 'non-idempotent', toolCallId: 'c3' }).effect
  rt.effects.commit(done.id, { externalRef: 'file-1' })
  now += 501
  const recovery = rt.recoverOrphans({ now })
  assert.equal(recovery.recovered, 1)
  assert.ok(recovery.effects.unknown.includes(nonIdem.id))
  assert.ok(recovery.effects.retryable.includes(idem.id))
  assert.ok(recovery.effects.committed.includes(done.id))
  assert.equal(rt.effects.get(nonIdem.id).status, 'unknown')
  assert.equal(rt.effects.get(idem.id).status, 'intent')
  assert.equal(rt.effects.get(done.id).status, 'committed')
  assert.equal(rt.getAttempt(attempt.id).status, 'orphaned')
  // Shared JSONL log: a fresh runtime reconstructs both mission and effect state.
  const reopened = new MissionRuntime({ file, clock: () => now })
  assert.equal(reopened.effects.get(nonIdem.id).status, 'unknown')
  assert.equal(reopened.effects.get(idem.id).status, 'intent')
  assert.equal(reopened.effects.get(done.id).status, 'committed')
  assert.equal(reopened.getAttempt(attempt.id).status, 'orphaned')
  assert.equal(reopened.listTasks('m1')[0].status, 'ready')
})

function setupRuntime() {
  const rt = new MissionRuntime({ clock: () => 1_000_000 })
  rt.createMission({ id: 'm1', goal: 'ship' })
  rt.acceptPlan('m1', { tasks: [{ id: 'a', goal: 'implement', maxAttempts: 2 }, { id: 'b', goal: 'test', deps: ['a'], maxAttempts: 2 }] })
  rt.armMission('m1', { expectedRevision: rt.getMission('m1').revision })
  rt.startMission('m1', { expectedRevision: rt.getMission('m1').revision })
  return rt
}

test('MissionDriver executes ready DAG with worker effects and retries a failed evaluation', async () => {
  const rt = setupRuntime()
  const runs = []
  const worker = new FunctionWorkerAdapter({
    id: 'worker-1', sessionId: ({ task }) => `session-${task.id}`,
    async run({ task, attempt, effects }) {
      runs.push(`${task.id}#${attempt.epoch}`)
      const effect = await runToolEffect(effects, { missionId: 'm1', taskId: task.id, attemptId: attempt.id, tool: 'mock_tool', argsDigest: { task: task.id }, sideEffect: 'idempotent', toolCallId: `call-${task.id}` }, async () => ({ ok: true, task: task.id }))
      return { output: { task: task.id, effectId: effect.effect.id }, checkpoint: { sessionSeq: runs.length }, handoff: { next: task.id === 'a' ? ['b'] : [] } }
    },
  })
  let bChecks = 0
  const evaluator = new FunctionEvaluator({
    id: 'evaluator-1',
    async evaluate({ task, attempt, effects, runtime }) {
      if (task.id === 'b') {
        bChecks++
        if (bChecks === 1) return { verdict: 'fail', reason: 'first check failed' }
      }
      const committed = effects.list({ attemptId: attempt.id, status: 'committed' })
      return { verdict: committed.length === 1 ? 'pass' : 'fail', evidence: committed.map((e) => ({ hash: e.resultDigest, ref: e.id })) }
    },
  })
  const driver = new MissionDriver({ runtime: rt })
  const result = await driver.runUntilIdle('m1', { worker, evaluator })
  assert.equal(result.status, 'completed')
  assert.equal(result.steps, 3) // a once, b twice due to one verification failure
  assert.equal(result.evaluations, 3)
  assert.equal(result.retries, 1)
  assert.deepEqual(runs, ['a#1', 'b#1', 'b#2'])
  const state = rt.getState('m1')
  assert.ok(state.tasks.every((t) => t.status === 'done'))
  assert.equal(state.evaluations.filter((e) => e.verdict === 'fail').length, 1)
  assert.equal(rt.effects.list({ missionId: 'm1', status: 'committed' }).length, 3) // 3 attempts × 1 idempotent tool, keys differ by attempt
  // Worker session accounts were bound under a mission budget envelope when coordinator is present.
  assert.equal(state.attempts.find((a) => a.taskId === 'b' && a.epoch === 2).status, 'settled')
})

test('MissionDriver retries transient worker errors, fails mission on permanent worker error, and records evaluator errors as failed evaluation', async () => {
  // Transient worker error on a, evaluator throws once on b, then everything passes.
  const rt = setupRuntime()
  let aRuns = 0
  let bEvalThrows = 0
  const worker = new FunctionWorkerAdapter({ id: 'flaky', run: async ({ task }) => {
    if (task.id === 'a' && ++aRuns === 1) { const e = new Error('network hiccup'); e.classification = 'transient'; throw e }
    return { output: { ok: task.id } }
  } })
  const evaluator = new FunctionEvaluator({ id: 'ev', evaluate: async ({ task }) => {
    if (task.id === 'b' && ++bEvalThrows === 1) throw new Error('judge unavailable')
    return { verdict: 'pass', evidence: [{ hash: `sha256:${task.id}` }] }
  } })
  const driver = new MissionDriver({ runtime: rt })
  const result = await driver.runUntilIdle('m1', { worker, evaluator })
  assert.equal(result.status, 'completed')
  assert.equal(result.workerErrors, 1)
  assert.equal(result.evaluatorErrors, 1)
  assert.equal(result.retries, 2)
  assert.equal(result.steps, 4) // a: error+success, b: judge-error+success
  assert.equal(aRuns, 2); assert.equal(bEvalThrows, 2)

  // Permanent worker error fails the task and mission with no further retry.
  const rt2 = setupRuntime()
  let calls = 0
  const badWorker = new FunctionWorkerAdapter({ id: 'bad', run: async () => { calls++; const e = new Error('unsatisfiable constraints'); e.classification = 'permanent'; throw e } })
  const okEvaluator = new FunctionEvaluator({ id: 'ev', evaluate: async () => ({ verdict: 'pass', evidence: [{ hash: 'h' }] }) })
  const result2 = await new MissionDriver({ runtime: rt2 }).runUntilIdle('m1', { worker: badWorker, evaluator: okEvaluator })
  assert.equal(calls, 1)
  assert.equal(result2.status, 'failed')
  assert.equal(rt2.listTasks('m1')[0].status, 'failed')
  assert.equal(rt2.getMission('m1').failureReason.includes('unsatisfiable constraints'), true)
})
