// SPDX-License-Identifier: MIT
// M2 Effect Ledger + MissionDriver fixtures (ADR-0017).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EffectLedger, runToolEffect } from '../../src/mission/effect-ledger.js'
import { MissionRuntime } from '../../src/mission/runtime.js'
import { MissionDriver, FunctionWorkerAdapter, FunctionEvaluator } from '../../src/mission/driver.js'

function setupRuntime() {
  const rt = new MissionRuntime({ clock: () => 1_000_000 })
  rt.createMission({ id: 'm1', goal: 'ship' })
  rt.acceptPlan('m1', { tasks: [{ id: 'a', goal: 'implement', maxAttempts: 2 }, { id: 'b', goal: 'test', deps: ['a'], maxAttempts: 2 }] })
  rt.armMission('m1', { expectedRevision: rt.getMission('m1').revision })
  rt.startMission('m1', { expectedRevision: rt.getMission('m1').revision })
  return rt
}

export default {
  name: 'm2-effects-driver',
  version: '0.1.0',
  fixtures: [
    {
      id: 'effect-idempotency-and-unknown',
      title: 'runToolEffect records intent-first, never re-executes a committed idempotency key, records known failure and refuses unknown retry',
      async run() {
        const ledger = new EffectLedger({ clock: () => 5000 })
        let executions = 0
        const meta = { missionId: 'm1', attemptId: 'att-1', tool: 'charge', argsDigest: { amount: 9 }, sideEffect: 'idempotent', toolCallId: 'c1' }
        const first = await runToolEffect(ledger, meta, async () => { executions++; return { receipt: 'r-1' } }, (r) => ({ externalRef: r.receipt }))
        const replay = await runToolEffect(ledger, meta, async () => { executions++; return { receipt: 'r-2' } })
        let failed = false
        try { await runToolEffect(ledger, { ...meta, toolCallId: 'c2' }, async () => { throw new Error('gateway 500') }) } catch (e) { failed = /gateway 500/.test(e.message) }
        const unknownMeta = { ...meta, tool: 'mail.send', sideEffect: 'non-idempotent', toolCallId: 'c3' }
        const intent = ledger.beginIntent(unknownMeta).effect
        ledger.markUnknown(intent.id, { reason: 'crash window' })
        let unknownRefused = false; let ran = false
        try { await runToolEffect(ledger, unknownMeta, async () => { ran = true; return {} }) } catch (e) { unknownRefused = e.code === 'EFFECT_UNKNOWN' }
        const pass = first.effect.status === 'committed' && first.effect.externalRef === 'r-1' && replay.replayed === true && executions === 1 && failed && ledger.list({ status: 'failed' }).length === 1 && unknownRefused && !ran && ledger.get(intent.id).status === 'unknown'
        return { pass, baseline: 'at-least-once / no intent record; duplicate side effects after retry', cairnline: `executions=${executions}; committed=${first.effect.id}; replayReused=${replay.replayed}; knownFailure=${failed}; unknownRefused=${unknownRefused}` }
      },
    },
    {
      id: 'effect-orphan-reconciliation',
      title: 'Orphaned attempt: non-idempotent pending intents become unknown, idempotent stay retryable, committed untouched, persisted in shared JSONL',
      async run() {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cairnline-m2-effects-'))
        try {
          const file = path.join(dir, 'events.jsonl')
          let now = 9_000_000
          const rt = new MissionRuntime({ file, clock: () => now, leaseTtlMs: 500 })
          rt.createMission({ id: 'm1', goal: 'effects' }); rt.acceptPlan('m1', { tasks: [{ id: 'a', goal: 'work', maxAttempts: 2 }] })
          rt.armMission('m1', { expectedRevision: rt.getMission('m1').revision }); rt.startMission('m1', { expectedRevision: rt.getMission('m1').revision })
          const att = rt.claimTask('a', { workerId: 'w' })
          const pay = rt.effects.beginIntent({ missionId: 'm1', taskId: 'a', attemptId: att.id, tool: 'pay', sideEffect: 'non-idempotent', toolCallId: 'c1' }).effect
          const fetch = rt.effects.beginIntent({ missionId: 'm1', taskId: 'a', attemptId: att.id, tool: 'fetch', sideEffect: 'idempotent', toolCallId: 'c2' }).effect
          const write = rt.effects.beginIntent({ missionId: 'm1', taskId: 'a', attemptId: att.id, tool: 'write', sideEffect: 'non-idempotent', toolCallId: 'c3' }).effect
          rt.effects.commit(write.id, { externalRef: 'file-1' })
          now += 501
          const recovery = rt.recoverOrphans({ now })
          const reopened = new MissionRuntime({ file, clock: () => now })
          const pass = recovery.recovered === 1 && recovery.effects.unknown.includes(pay.id) && recovery.effects.retryable.includes(fetch.id) && recovery.effects.committed.includes(write.id)
            && reopened.effects.get(pay.id).status === 'unknown' && reopened.effects.get(fetch.id).status === 'intent' && reopened.effects.get(write.id).status === 'committed'
            && reopened.getAttempt(att.id).status === 'orphaned' && reopened.listTasks('m1')[0].status === 'ready'
          return { pass, baseline: 'pending effects lost or blindly retried after crash', cairnline: `recovered=${recovery.recovered}; pay=${reopened.effects.get(pay.id).status}; fetch=${reopened.effects.get(fetch.id).status}; write=${reopened.effects.get(write.id).status}; retryable task=${reopened.listTasks('m1')[0].status}` }
        } finally { fs.rmSync(dir, { recursive: true, force: true }) }
      },
    },
    {
      id: 'driver-dag-effects-retry',
      title: 'MissionDriver runs ready DAG, commits worker effects, retries one failed verification, completes mission',
      async run() {
        const rt = setupRuntime()
        let bChecks = 0
        const worker = new FunctionWorkerAdapter({ id: 'worker', sessionId: ({ task }) => `s-${task.id}`, run: async ({ task, attempt, effects }) => {
          const e = await runToolEffect(effects, { missionId: 'm1', taskId: task.id, attemptId: attempt.id, tool: 'mock_tool', argsDigest: { task: task.id }, sideEffect: 'idempotent', toolCallId: `call-${task.id}` }, async () => ({ ok: true, task: task.id }))
          return { output: { task: task.id, effectId: e.effect.id } }
        } })
        const evaluator = new FunctionEvaluator({ id: 'ev', evaluate: async ({ task, attempt, effects }) => {
          if (task.id === 'b' && ++bChecks === 1) return { verdict: 'fail', reason: 'first check failed' }
          const committed = effects.list({ attemptId: attempt.id, status: 'committed' })
          return { verdict: committed.length === 1 ? 'pass' : 'fail', evidence: committed.map((e) => ({ hash: e.resultDigest, ref: e.id })) }
        } })
        const result = await new MissionDriver({ runtime: rt }).runUntilIdle('m1', { worker, evaluator })
        const state = rt.getState('m1')
        const pass = result.status === 'completed' && result.steps === 3 && result.evaluations === 3 && result.retries === 1 && state.tasks.every((t) => t.status === 'done') && rt.effects.list({ missionId: 'm1', status: 'committed' }).length === 3
        return { pass, baseline: 'no driver or effect accounting across worker attempts', cairnline: `status=${result.status}; steps=${result.steps}; evaluations=${result.evaluations}; retries=${result.retries}; committedEffects=${rt.effects.list({ missionId: 'm1', status: 'committed' }).length}` }
      },
    },
    {
      id: 'driver-retry-policies',
      title: 'MissionDriver retries transient worker errors and evaluator exceptions; permanent worker error fails task/mission',
      async run() {
        const rt = setupRuntime()
        let aRuns = 0; let bEvalThrows = 0
        const worker = new FunctionWorkerAdapter({ id: 'flaky', run: async ({ task }) => {
          if (task.id === 'a' && ++aRuns === 1) { const e = new Error('network hiccup'); e.classification = 'transient'; throw e }
          return { output: { ok: task.id } }
        } })
        const evaluator = new FunctionEvaluator({ id: 'ev', evaluate: async ({ task }) => {
          if (task.id === 'b' && ++bEvalThrows === 1) throw new Error('judge unavailable')
          return { verdict: 'pass', evidence: [{ hash: `sha256:${task.id}` }] }
        } })
        const r1 = await new MissionDriver({ runtime: rt }).runUntilIdle('m1', { worker, evaluator })
        const rt2 = setupRuntime()
        let calls = 0
        const bad = new FunctionWorkerAdapter({ id: 'bad', run: async () => { calls++; const e = new Error('unsatisfiable constraints'); e.classification = 'permanent'; throw e } })
        const okEval = new FunctionEvaluator({ id: 'ev', evaluate: async () => ({ verdict: 'pass', evidence: [{ hash: 'h' }] }) })
        const r2 = await new MissionDriver({ runtime: rt2 }).runUntilIdle('m1', { worker: bad, evaluator: okEval })
        const pass = r1.status === 'completed' && r1.workerErrors === 1 && r1.evaluatorErrors === 1 && r1.retries === 2 && r1.steps === 4 && r2.status === 'failed' && calls === 1 && rt2.listTasks('m1')[0].status === 'failed'
        return { pass, baseline: 'retry storm or permanent failure ignored', cairnline: `transient/evaluator run: status=${r1.status} steps=${r1.steps} retries=${r1.retries} workerErrors=${r1.workerErrors} evaluatorErrors=${r1.evaluatorErrors}; permanent run: status=${r2.status} calls=${calls}` }
      },
    },
  ],
}
