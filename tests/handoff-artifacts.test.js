// SPDX-License-Identifier: MIT
// M2 ArtifactStore + structured Handoff tests (ADR-0018).
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ArtifactStore, normalizeArtifactRef } from '../src/mission/artifacts.js'
import { MissionRuntime } from '../src/mission/runtime.js'
import { MissionDriver, FunctionWorkerAdapter, FunctionEvaluator } from '../src/mission/driver.js'

function tempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `cairnline-handoff-${prefix}-`))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

function setupRuntime(options = {}) {
  let now = 1_000_000
  const rt = new MissionRuntime({ clock: () => now, ...options })
  rt.createMission({ id: 'm1', goal: 'ship' })
  rt.acceptPlan('m1', { tasks: [{ id: 'a', goal: 'implement', maxAttempts: 2 }] })
  rt.armMission('m1', { expectedRevision: rt.getMission('m1').revision })
  rt.startMission('m1', { expectedRevision: rt.getMission('m1').revision })
  return rt
}

test('ArtifactStore is content-addressed, deduplicated, persistent, and detects tampering', (t) => {
  const dir = tempDir(t, 'store')
  const store = new ArtifactStore({ dir: path.join(dir, 'artifacts'), clock: () => 42_000 })
  const first = store.put('evidence body', { mediaType: 'text/plain' })
  assert.match(first.ref, /^sha256:[a-f0-9]{64}$/)
  assert.equal(first.size, 13)
  const again = store.put('evidence body')
  assert.equal(again.ref, first.ref)
  assert.equal(again.path, first.path)
  assert.equal(normalizeArtifactRef(first.ref), first.hex)
  assert.equal(normalizeArtifactRef(first.ref.toUpperCase()), first.hex)
  assert.equal(normalizeArtifactRef('not-a-hash'), null)
  assert.equal(store.get(first.ref).toString('utf8'), 'evidence body')
  assert.equal(store.verify(first.ref), true)
  assert.equal(store.verify(first.ref.toUpperCase()), true)
  // Reload from disk: same content-address and metadata.
  const reopened = new ArtifactStore({ dir: path.join(dir, 'artifacts') })
  assert.equal(reopened.has(first.ref), true)
  assert.equal(reopened.verify(first.ref), true)
  assert.equal(reopened.list().length, 1)
  assert.equal(reopened.list()[0].mediaType, 'text/plain')
  // Tampering with the blob is detected by hash re-computation.
  fs.writeFileSync(first.path, 'tampered')
  assert.equal(reopened.verify(first.ref), false)
  assert.equal(reopened.verify('sha256:' + '0'.repeat(64)), false)
})

test('MissionRuntime verifies checkpoint artifact refs and evidence artifacts when ArtifactStore is configured', (t) => {
  const dir = tempDir(t, 'verify')
  const store = new ArtifactStore({ dir: path.join(dir, 'artifacts') })
  const rt = setupRuntime({ artifacts: store })
  const att = rt.claimTask('a', { workerId: 'w' })
  // Invalid checkpoint ref: rejected before submit; attempt stays active.
  assert.throws(() => rt.submitAttempt(att.id, { epoch: att.epoch, checkpoint: { sessionSeq: 3, artifactRefs: [`sha256:${'0'.repeat(64)}`] } }), (e) => e.code === 'CHECKPOINT_CORRUPT')
  assert.equal(rt.getAttempt(att.id).status, 'active')
  assert.throws(() => rt.submitAttempt(att.id, { epoch: att.epoch, checkpoint: { sessionSeq: -1 } }), (e) => e.code === 'CHECKPOINT_CORRUPT')
  const cpArtifact = store.put('workspace snapshot')
  const evidenceArtifact = store.put('test log: 3 passed')
  rt.submitAttempt(att.id, { epoch: att.epoch, output: { files: ['a.js'] }, checkpoint: { sessionSeq: 3, workspaceCommit: 'abc123', artifactRefs: [cpArtifact.ref] } })
  assert.equal(rt.getAttempt(att.id).status, 'submitted')
  // Evidence must exist and hash-match when the store is configured.
  assert.throws(() => rt.recordEvaluation('a', { attemptId: att.id, epoch: att.epoch, verdict: 'pass', evidence: [{ hash: `sha256:${'f'.repeat(64)}` }] }), (e) => e.code === 'EVIDENCE_NOT_FOUND')
  assert.equal(rt.listTasks('m1')[0].status, 'submitted')
  rt.recordEvaluation('a', { attemptId: att.id, epoch: att.epoch, verdict: 'pass', evidence: [{ hash: evidenceArtifact.ref, note: 'unit tests' }] })
  const state = rt.getState('m1')
  assert.equal(state.mission.status, 'completed')
  assert.equal(state.attempts[0].status, 'settled')
  assert.deepEqual(state.attempts[0].checkpoint.artifactRefs, [cpArtifact.ref])
  assert.equal(state.evaluations[0].evidence[0].hash, evidenceArtifact.ref)
})

test('structured handoff is derived from the previous attempt and passed to the retry worker', async (t) => {
  const dir = tempDir(t, 'handoff')
  const store = new ArtifactStore({ dir: path.join(dir, 'artifacts') })
  const rt = setupRuntime({ artifacts: store })
  let evalCalls = 0
  const seenHandoffs = []
  const evidence = store.put('verification passed on second try')
  const worker = new FunctionWorkerAdapter({
    id: 'w', async run({ task, attempt, handoff }) {
      seenHandoffs.push(handoff)
      return {
        output: { attempt: attempt.epoch, result: 'partial implementation' },
        checkpoint: { sessionSeq: attempt.epoch * 10, workspaceCommit: `commit-${attempt.epoch}` },
        handoff: { done: ['scaffold'], remaining: ['fix assertion'], decisions: ['use plan A'], nextSteps: ['rerun tests'], pitfalls: ['flaky fixture 2'] },
      }
    },
  })
  const evaluator = new FunctionEvaluator({
    id: 'ev', async evaluate({ attempt }) {
      evalCalls++
      if (evalCalls === 1) return { verdict: 'fail', reason: 'assertion mismatch at line 12' }
      return { verdict: 'pass', evidence: [{ hash: evidence.ref }] }
    },
  })
  const result = await new MissionDriver({ runtime: rt }).runUntilIdle('m1', { worker, evaluator, maxSteps: 10 })
  assert.equal(result.status, 'completed')
  assert.equal(result.steps, 2)
  assert.equal(seenHandoffs[0], null, 'first attempt has no previous handoff')
  assert.ok(seenHandoffs[1], 'retry attempt receives structured handoff')
  const h = seenHandoffs[1]
  const attempts = rt.listAttempts('m1')
  assert.equal(attempts.length, 2)
  assert.equal(h.schemaVersion, 1)
  assert.equal(h.fromAttemptId, attempts[0].id)
  assert.equal(h.fromEpoch, 1)
  assert.equal(h.attemptStatus, 'failed')
  assert.deepEqual(h.done, ['scaffold'])
  assert.deepEqual(h.remaining, ['fix assertion'])
  assert.deepEqual(h.decisions, ['use plan A'])
  assert.deepEqual(h.nextSteps, ['rerun tests'])
  assert.deepEqual(h.pitfalls, ['flaky fixture 2'])
  assert.equal(h.failure.reason, 'assertion mismatch at line 12')
  assert.equal(h.output.result, 'partial implementation')
  assert.equal(h.checkpoint.sessionSeq, 10)
  // The current attempt's handoff is persisted on the attempt and exposed for the next reader.
  const handoffNow = rt.buildHandoffForTask('a', { missionId: 'm1' })
  assert.equal(handoffNow.fromAttemptId, attempts[1].id)
  assert.equal(handoffNow.fromEpoch, 2)
  assert.equal(handoffNow.attemptStatus, 'settled')
  assert.deepEqual(handoffNow.evidenceRefs, [evidence.ref])
})

test('formatHandoff renders a compact deterministic prompt section', async () => {
  const rt = setupRuntime()
  const att = rt.claimTask('a', { workerId: 'w' })
  rt.submitAttempt(att.id, { epoch: att.epoch, output: { files: ['a'] }, checkpoint: { sessionSeq: 1 }, handoff: { done: ['a'], remaining: ['b'], decisions: ['d'], nextSteps: ['n'], pitfalls: ['p'] } })
  rt.recordEvaluation('a', { attemptId: att.id, epoch: att.epoch, verdict: 'fail', reason: 'unit tests red' })
  const handoff = rt.buildHandoffForTask('a', { missionId: 'm1' })
  const { formatHandoff } = await import('../src/mission/handoff.js')
  const text = formatHandoff(handoff)
  assert.match(text, /^## Handoff for task a \(from attempt att_/)
  assert.match(text, /Goal: implement/)
  assert.match(text, /Done:\n- a/)
  assert.match(text, /Remaining:\n- b/)
  assert.match(text, /Next steps:\n- n/)
  assert.match(text, /Previous verification failure: unit tests red/)
  assert.match(text, /Checkpoint: \{"sessionSeq":1\}/)
  assert.equal(formatHandoff(null), '')
})
