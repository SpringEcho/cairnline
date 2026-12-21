// SPDX-License-Identifier: MIT
// M2 DSH subagent worker/evaluator adapter tests (ADR-0019), using a fake
// `subagents.startActivation` service with the documented activation shape.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DshSubagentWorkerAdapter, DshSubagentEvaluator } from '../src/mission/dsh-subagent-adapter.js'
import { ArtifactStore } from '../src/mission/artifacts.js'
import { MissionRuntime } from '../src/mission/runtime.js'
import { MissionDriver } from '../src/mission/driver.js'
const promptText = (p) => Array.isArray(p) ? p.map((b) => b.text ?? '').join('\n') : String(p ?? '')

class FakeSubagents {
  constructor(responder) { this.responder = responder; this.calls = []; this.disposed = 0 }
  async startActivation(request) {
    this.calls.push(request)
    const index = this.calls.length
    const result = await this.responder(request, index)
    return {
      childId: `child-${index}`, name: request.name ?? `agent-${index}`, result: Promise.resolve(result),
      dispose: async () => { this.disposed++ },
    }
  }
}

function tempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `cairnline-dsh-adapter-${prefix}-`))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('DshSubagentWorkerAdapter starts a caller-delivery activation, passes task+handoff prompt, parses structured result and disposes', async () => {
  const subagents = new FakeSubagents(async () => ({
    stopReason: 'completed', output: [{ type: 'text', text: 'ignored when structured exists' }],
    structured: { output: { files: ['a.js'] }, checkpoint: { sessionSeq: 4, workspaceCommit: 'abc' }, handoff: { done: ['a'], nextSteps: ['test'] } },
  }))
  const parent = { id: 'parent-agent' }
  const adapter = new DshSubagentWorkerAdapter({ id: 'w-dsh', subagents, parent, name: 'g3-worker', provider: 'spawn' })
  const handoff = { taskId: 'a', fromAttemptId: 'att_old', fromEpoch: 1, attemptStatus: 'failed', goal: 'implement', done: ['scaffold'], remaining: ['fix test'], failure: { reason: 'tests red' }, evidenceRefs: [], nextSteps: [], pitfalls: [], decisions: [] }
  const result = await adapter.run({ missionId: 'm1', task: { id: 'a', goal: 'implement' }, attempt: { id: 'att_new', epoch: 2 }, handoff })
  assert.equal(subagents.calls.length, 1)
  const req = subagents.calls[0]
  assert.equal(req.provider, 'spawn'); assert.equal(req.name, 'g3-worker'); assert.equal(req.label, 'cairnline-worker'); assert.equal(req.delivery, 'caller'); assert.equal(req.parent, parent)
  assert.match(promptText(req.prompt), /mission m1, task a/)
  assert.match(promptText(req.prompt), /Task goal: implement/)
  assert.match(promptText(req.prompt), /Done:\n- scaffold/)
  assert.match(promptText(req.prompt), /Previous verification failure: tests red/)
  assert.deepEqual(result.output, { files: ['a.js'] })
  assert.deepEqual(result.checkpoint, { sessionSeq: 4, workspaceCommit: 'abc' })
  assert.deepEqual(result.handoff, { done: ['a'], nextSteps: ['test'] })
  assert.equal(subagents.disposed, 1)
})

test('DshSubagentWorkerAdapter falls back to plain text output and throws (with dispose) on non-completed stopReason', async () => {
  let responder = async () => ({ stopReason: 'completed', output: [{ type: 'text', text: 'part one' }, { type: 'text', text: 'part two' }] })
  const subagents = new FakeSubagents((req, i) => responder(req, i))
  const parent = { id: 'p' }
  const adapter = new DshSubagentWorkerAdapter({ subagents, parent })
  const first = await adapter.run({ missionId: 'm1', task: { id: 'a', goal: 'x' }, attempt: { id: 'att', epoch: 1 }, handoff: null })
  assert.deepEqual(first.output, { text: 'part one\npart two' })
  assert.deepEqual(first.checkpoint, { sessionSeq: 0, childId: 'child-1' })
  assert.equal(first.handoff, null)
  assert.equal(subagents.disposed, 1)
  responder = async () => ({ stopReason: 'error', diagnostic: 'provider overloaded', output: [] })
  await assert.rejects(() => adapter.run({ missionId: 'm1', task: { id: 'a', goal: 'x' }, attempt: { id: 'att', epoch: 1 }, handoff: null }), (e) => e.code === 'SUBAGENT_FAILED' && /provider overloaded/.test(e.message))
  assert.equal(subagents.disposed, 2, 'activation is disposed even when the subagent fails')
})

test('DshSubagentEvaluator parses structured/text JSON, synthesizes pass evidence (artifact when configured), and rejects invalid verdicts', async (t) => {
  const dir = tempDir(t, 'eval')
  const store = new ArtifactStore({ dir: path.join(dir, 'artifacts') })
  const parent = { id: 'p' }
  const responses = [
    { structured: { verdict: 'pass', reason: 'tests green' } },
    { output: [{ type: 'text', text: 'Result:\n```json\n{"verdict":"fail","reason":"lint errors","evidence":[{"hash":"sha256:abc","note":"lint log"}]}\n```' }] },
    { structured: { verdict: 'pass', evidence: [{ hash: 'sha256:caller-supplied', note: 'external evidence' }], reason: 'ok' } },
    { structured: { verdict: 'maybe' } },
  ]
  const subagents = new FakeSubagents(async (req, i) => responses[i - 1])
  const evaluator = new DshSubagentEvaluator({ subagents, parent, artifacts: store })
  const input = { missionId: 'm1', task: { id: 'a', goal: 'implement' }, attempt: { id: 'att', epoch: 1, output: { files: ['a'] }, handoff: { done: ['a'] }, checkpoint: { sessionSeq: 2 } } }
  const passed = await evaluator.evaluate(input)
  assert.equal(passed.verdict, 'pass'); assert.equal(passed.reason, 'tests green'); assert.equal(passed.evidence.length, 1)
  assert.equal(store.verify(passed.evidence[0].hash), true, 'pass evidence without explicit hash is stored as a real artifact')
  const failed = await evaluator.evaluate(input)
  assert.equal(failed.verdict, 'fail'); assert.equal(failed.reason, 'lint errors'); assert.equal(failed.evidence[0].hash, 'sha256:abc')
  const explicit = await evaluator.evaluate(input)
  assert.equal(explicit.evidence[0].hash, 'sha256:caller-supplied')
  await assert.rejects(() => evaluator.evaluate(input), (e) => e.code === 'INVALID_EVALUATION')
  assert.equal(subagents.disposed, 4)
  assert.equal(subagents.calls.length, 4)
  assert.match(promptText(subagents.calls[0].prompt), /independent Cairnline evaluator/)
  assert.match(promptText(subagents.calls[0].prompt), /"files":\["a"\]/)
})

test('MissionDriver + DSH subagent adapters complete a retrying mission with structured handoff and artifact-backed evidence', async (t) => {
  const dir = tempDir(t, 'driver')
  const store = new ArtifactStore({ dir: path.join(dir, 'artifacts') })
  let now = 1_000_000
  const rt = new MissionRuntime({ clock: () => now, artifacts: store })
  rt.createMission({ id: 'm1', goal: 'ship' })
  rt.acceptPlan('m1', { tasks: [{ id: 'a', goal: 'implement feature', maxAttempts: 2 }] })
  rt.armMission('m1', { expectedRevision: rt.getMission('m1').revision })
  rt.startMission('m1', { expectedRevision: rt.getMission('m1').revision })
  const workerAgent = new FakeSubagents(async (req, i) => ({
    stopReason: 'completed', output: [{ type: 'text', text: `worker run ${i}` }],
    structured: { output: { try: i }, checkpoint: { sessionSeq: i * 10, workspaceCommit: `commit-${i}` }, handoff: { done: ['scaffold'], remaining: i === 1 ? ['fix test'] : [], nextSteps: ['run tests'] } },
  }))
  let evalCalls = 0
  const evaluatorAgent = new FakeSubagents(async () => {
    evalCalls++
    if (evalCalls === 1) return { stopReason: 'completed', output: [], structured: { verdict: 'fail', reason: 'unit tests red', evidence: [{ hash: 'sha256:ignore', note: 'failed run log' }] } }
    return { stopReason: 'completed', output: [{ type: 'text', text: 'all checks passed' }], structured: { verdict: 'pass', reason: 'all checks passed' } }
  })
  const worker = new DshSubagentWorkerAdapter({ subagents: workerAgent, parent: { id: 'lead' } })
  const evaluator = new DshSubagentEvaluator({ subagents: evaluatorAgent, parent: { id: 'lead' }, artifacts: store })
  const result = await new MissionDriver({ runtime: rt }).runUntilIdle('m1', { worker, evaluator })
  assert.equal(result.status, 'completed')
  assert.equal(result.steps, 2)
  assert.equal(result.retries, 1)
  assert.equal(workerAgent.calls.length, 2)
  assert.equal(evaluatorAgent.calls.length, 2)
  assert.equal(workerAgent.disposed, 2)
  assert.equal(evaluatorAgent.disposed, 2)
  // Second worker prompt carries the structured handoff from the failed first attempt.
  assert.match(promptText(workerAgent.calls[1].prompt), /Previous verification failure: unit tests red/)
  assert.match(promptText(workerAgent.calls[1].prompt), /Done:\n- scaffold/)
  const state = rt.getState('m1')
  assert.equal(state.attempts.length, 2)
  assert.equal(state.attempts[0].status, 'failed')
  assert.equal(state.attempts[1].status, 'settled')
  assert.deepEqual(state.evaluations.map((e) => e.verdict), ['fail', 'pass'])
  assert.equal(store.verify(state.evaluations[1].evidence[0].hash), true)
})
