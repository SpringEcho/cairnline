// SPDX-License-Identifier: MIT
// M2 automatic tool→EffectLedger interceptor + attempt session binding tests (ADR-0021).
import test from 'node:test'
import assert from 'node:assert/strict'
import { MissionRuntime } from '../src/mission/runtime.js'
import { createToolEffectInterceptor, defaultSideEffectForTool } from '../src/mission/tool-effect-interceptor.js'
import { DshSubagentWorkerAdapter } from '../src/mission/dsh-subagent-adapter.js'
import { argsDigest } from '../src/core/util.js'

function setup(sessionId = 'worker-s') {
  const rt = new MissionRuntime({ clock: () => 1_000_000 })
  rt.createMission({ id: 'm1', goal: 'tool effects' })
  rt.acceptPlan('m1', { tasks: [{ id: 'a', goal: 'work', maxAttempts: 2 }] })
  rt.armMission('m1', { expectedRevision: rt.getMission('m1').revision })
  rt.startMission('m1', { expectedRevision: rt.getMission('m1').revision })
  const attempt = rt.claimTask('a', { workerId: 'w', sessionId })
  return { rt, attempt }
}

const execOf = (name, callId, sessionId = 'worker-s', args = { path: 'a.txt' }) => ({ name, callId, arguments: args, agent: { session: { id: sessionId } } })

test('interceptor records intent before next(), commits on success, and refuses committed replay', async () => {
  const { rt, attempt } = setup()
  let nextCalls = 0
  const seenAtNext = []
  const intercept = createToolEffectInterceptor({ runtime: rt, sideEffectForTool: (tool) => tool === 'write' ? 'idempotent' : defaultSideEffectForTool(tool) })
  const exec = execOf('write', 'call-1')
  const success = { isError: false, value: { ok: true }, content: [] }
  const result = await intercept(exec, async () => { nextCalls++; seenAtNext.push(rt.effects.list({ attemptId: attempt.id }).map((e) => e.status)); return success })
  assert.equal(result, success)
  assert.equal(nextCalls, 1)
  assert.deepEqual(seenAtNext[0], ['intent'], 'effect.intent exists before the tool body runs')
  const effects = rt.effects.list({ attemptId: attempt.id })
  assert.equal(effects.length, 1)
  assert.equal(effects[0].status, 'committed')
  assert.equal(effects[0].tool, 'write')
  assert.equal(effects[0].sideEffect, 'idempotent')
  assert.equal(effects[0].missionId, 'm1'); assert.equal(effects[0].taskId, 'a')
  assert.match(effects[0].resultDigest, /^sha256:[a-f0-9]{64}$/)
  // Same toolCallId (same idempotency key) after commit is not executed again.
  await assert.rejects(() => intercept(exec, async () => { nextCalls++; return success }), (e) => e.code === 'EFFECT_REPLAYED')
  assert.equal(nextCalls, 1)
})

test('interceptor records known failures for isError results and thrown errors; unknown and unresolved non-idempotent intents refuse execution', async () => {
  const { rt, attempt } = setup()
  const intercept = createToolEffectInterceptor({ runtime: rt, sideEffectForTool: (tool) => tool === 'write' ? 'idempotent' : defaultSideEffectForTool(tool) })
  // Tool returns a failure result: returned unchanged, effect -> failed.
  const failureResult = { isError: true, error: { message: 'disk full' }, content: [] }
  const failed = await intercept(execOf('write', 'call-2'), async () => failureResult)
  assert.equal(failed, failureResult)
  const failedEffect = rt.effects.list({ attemptId: attempt.id, status: 'failed' })
  assert.equal(failedEffect.length, 1); assert.match(failedEffect[0].reason, /disk full/)
  // Tool body throws: rethrown unchanged, effect -> failed.
  await assert.rejects(() => intercept(execOf('write', 'call-3'), async () => { throw new Error('explode') }), /explode/)
  assert.match(rt.effects.list({ attemptId: attempt.id, status: 'failed' }).find((e) => e.idempotencyKey.includes('call-3')).reason, /explode/)
  // Unknown effect refuses automatic retry before next().
  const unknownExec = execOf('pwsh', 'call-4', 'worker-s', { command: 'do-expensive-thing' })
  const seeded = rt.effects.beginIntent({ missionId: 'm1', taskId: 'a', attemptId: attempt.id, tool: 'pwsh', argsDigest: argsDigest(unknownExec.arguments), sideEffect: 'non-idempotent', toolCallId: 'call-4' }).effect
  rt.effects.markUnknown(seeded.id, { reason: 'crash window' })
  let called = false
  await assert.rejects(() => intercept(unknownExec, async () => { called = true; return { isError: false } }), (e) => e.code === 'EFFECT_UNKNOWN')
  assert.equal(called, false)
  // Unresolved non-idempotent intent refuses automatic retry too.
  const unresolvedExec = execOf('pwsh', 'call-5', 'worker-s', { command: 'another-thing' })
  rt.effects.beginIntent({ missionId: 'm1', taskId: 'a', attemptId: attempt.id, tool: 'pwsh', argsDigest: argsDigest(unresolvedExec.arguments), sideEffect: 'non-idempotent', toolCallId: 'call-5' })
  await assert.rejects(() => intercept(unresolvedExec, async () => { called = true; return { isError: false } }), (e) => e.code === 'EFFECT_UNRESOLVED')
  assert.equal(called, false)
})

test('interceptor skips non-mission sessions, read-only/default-none tools, and attempts no longer active', async () => {
  const { rt, attempt } = setup('worker-s')
  const intercept = createToolEffectInterceptor({ runtime: rt })
  let calls = 0
  const next = async () => { calls++; return { isError: false, value: {} } }
  await intercept(execOf('write', 'c-other', 'some-other-session'), next)
  await intercept(execOf('read', 'c-read', 'worker-s'), next)
  assert.equal(calls, 2)
  assert.equal(rt.effects.list({ missionId: 'm1' }).length, 0)
  // After the attempt is submitted, it is no longer active and is not intercepted.
  rt.submitAttempt(attempt.id, { epoch: attempt.epoch })
  assert.equal(rt.findActiveAttemptBySession('worker-s'), null)
  await intercept(execOf('write', 'c-after-submit', 'worker-s'), next)
  assert.equal(calls, 3)
  assert.equal(rt.effects.list({ missionId: 'm1' }).length, 0)
  assert.throws(() => rt.bindAttemptSession(attempt.id, 'child-x'), (e) => e.code === 'ATTEMPT_NOT_ACTIVE')
})

test('DshSubagentWorkerAdapter binds the activation childId to the active attempt; interceptor routes that child session', async () => {
  const { rt, attempt } = setup('placeholder')
  const subagents = {
    calls: [],
    async startActivation(request) {
      this.calls.push(request)
      return { childId: 'child-77', name: 'agent-1', result: Promise.resolve({ stopReason: 'completed', output: [{ type: 'text', text: 'done' }], structured: { output: { ok: true }, checkpoint: { sessionSeq: 0 } } }), dispose: async () => {} }
    },
  }
  const worker = new DshSubagentWorkerAdapter({ subagents, parent: { id: 'lead' } })
  await worker.run({ missionId: 'm1', task: { id: 'a', goal: 'work' }, attempt, runtime: rt, handoff: null })
  const bound = rt.getAttempt(attempt.id)
  assert.equal(bound.sessionId, 'child-77')
  assert.equal(rt.findActiveAttemptBySession('child-77').taskId, 'a')
  const intercept = createToolEffectInterceptor({ runtime: rt, sideEffectForTool: () => 'idempotent' })
  const exec = execOf('write', 'call-child', 'child-77', { path: 'result.txt' })
  const result = await intercept(exec, async () => ({ isError: false, value: { written: true }, content: [] }))
  assert.equal(result.isError, false)
  const effects = rt.effects.list({ attemptId: attempt.id })
  assert.equal(effects.length, 1)
  assert.equal(effects[0].status, 'committed'); assert.equal(effects[0].tool, 'write')
  // Binding is persisted in the JSONL log / attempt state and can be changed.
  rt.bindAttemptSession(attempt.id, 'child-88')
  assert.equal(rt.findActiveAttemptBySession('child-77'), null)
  assert.equal(rt.findActiveAttemptBySession('child-88').id, attempt.id)
})
