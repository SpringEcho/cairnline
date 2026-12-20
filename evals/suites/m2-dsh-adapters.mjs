// SPDX-License-Identifier: MIT
// M2 DSH subagent worker/evaluator adapter fixtures (ADR-0019), using a fake
// subagents.startActivation service that follows the documented DSH shape.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DshSubagentWorkerAdapter, DshSubagentEvaluator } from '../../src/mission/dsh-subagent-adapter.js'
import { ArtifactStore } from '../../src/mission/artifacts.js'
import { MissionRuntime } from '../../src/mission/runtime.js'
import { MissionDriver } from '../../src/mission/driver.js'

class FakeSubagents {
  constructor(responder) { this.responder = responder; this.calls = []; this.disposed = 0 }
  async startActivation(request) {
    this.calls.push(request)
    const index = this.calls.length
    const result = await this.responder(request, index)
    return { childId: `child-${index}`, name: request.name ?? `agent-${index}`, result: Promise.resolve(result), dispose: async () => { this.disposed++ } }
  }
}

export default {
  name: 'm2-dsh-adapters',
  version: '0.1.0',
  fixtures: [
    {
      id: 'dsh-worker-structured-result',
      title: 'DshSubagentWorkerAdapter starts caller-delivery activation with task+handoff prompt and parses structured result',
      async run() {
        const subagents = new FakeSubagents(async () => ({ stopReason: 'completed', output: [{ type: 'text', text: 'fallback' }], structured: { output: { files: ['a.js'] }, checkpoint: { sessionSeq: 4, workspaceCommit: 'abc' }, handoff: { done: ['a'], nextSteps: ['test'] } } }))
        const parent = { id: 'parent' }
        const adapter = new DshSubagentWorkerAdapter({ subagents, parent, name: 'g3-worker', provider: 'spawn' })
        const handoff = { taskId: 'a', fromAttemptId: 'att_old', fromEpoch: 1, attemptStatus: 'failed', goal: 'implement', done: ['scaffold'], remaining: ['fix test'], failure: { reason: 'tests red' }, evidenceRefs: [], nextSteps: [], pitfalls: [], decisions: [] }
        const result = await adapter.run({ missionId: 'm1', task: { id: 'a', goal: 'implement' }, attempt: { id: 'att_new', epoch: 2 }, handoff })
        const req = subagents.calls[0]
        const pass = req.provider === 'spawn' && req.name === 'g3-worker' && req.delivery === 'caller' && req.parent === parent && /mission m1, task a/.test(req.prompt) && /Task goal: implement/.test(req.prompt) && /Done:\n- scaffold/.test(req.prompt) && /Previous verification failure: tests red/.test(req.prompt) && result.output.files[0] === 'a.js' && result.checkpoint.sessionSeq === 4 && result.handoff.nextSteps[0] === 'test' && subagents.disposed === 1
        return { pass, baseline: 'no real worker adapter; manual prompt and result handling', cairnline: `activation delivery=${req.delivery}; promptChars=${req.prompt.length}; output files=${result.output.files.join(',')}; checkpoint.sessionSeq=${result.checkpoint.sessionSeq}; disposed=${subagents.disposed}` }
      },
    },
    {
      id: 'dsh-worker-text-fallback-and-failure-dispose',
      title: 'DshSubagentWorkerAdapter joins text blocks, maps failure stopReason to SUBAGENT_FAILED, and always disposes',
      async run() {
        let responder = async () => ({ stopReason: 'completed', output: [{ type: 'text', text: 'part one' }, { type: 'text', text: 'part two' }] })
        const subagents = new FakeSubagents((req, i) => responder(req, i))
        const adapter = new DshSubagentWorkerAdapter({ subagents, parent: { id: 'p' } })
        const first = await adapter.run({ missionId: 'm1', task: { id: 'a', goal: 'x' }, attempt: { id: 'att', epoch: 1 }, handoff: null })
        responder = async () => ({ stopReason: 'error', diagnostic: 'provider overloaded', output: [] })
        let failedCode = null
        try { await adapter.run({ missionId: 'm1', task: { id: 'a', goal: 'x' }, attempt: { id: 'att', epoch: 1 }, handoff: null }) } catch (e) { failedCode = e.code }
        const pass = first.output.text === 'part one\npart two' && first.checkpoint.childId === 'child-1' && failedCode === 'SUBAGENT_FAILED' && subagents.disposed === 2
        return { pass, baseline: 'failed activation leaks resources or hides stopReason', cairnline: `textJoined=${first.output.text.includes('\n')}; failureCode=${failedCode}; disposed=${subagents.disposed}` }
      },
    },
    {
      id: 'dsh-evaluator-json-and-evidence',
      title: 'DshSubagentEvaluator parses structured and fenced JSON, synthesizes artifact evidence for passes, rejects invalid verdicts, disposes each activation',
      async run() {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cairnline-m2-dsh-eval-'))
        try {
          const store = new ArtifactStore({ dir: path.join(dir, 'artifacts') })
          const responses = [
            { structured: { verdict: 'pass', reason: 'tests green' } },
            { output: [{ type: 'text', text: 'Result:\n```json\n{"verdict":"fail","reason":"lint errors","evidence":[{"hash":"sha256:abc","note":"lint log"}]}\n```' }] },
            { structured: { verdict: 'maybe' } },
          ]
          const subagents = new FakeSubagents(async (req, i) => responses[i - 1])
          const evaluator = new DshSubagentEvaluator({ subagents, parent: { id: 'p' }, artifacts: store })
          const input = { missionId: 'm1', task: { id: 'a', goal: 'implement' }, attempt: { id: 'att', epoch: 1, output: { files: ['a'] }, handoff: { done: ['a'] }, checkpoint: { sessionSeq: 2 } } }
          const passed = await evaluator.evaluate(input)
          const failed = await evaluator.evaluate(input)
          let invalidCode = null
          try { await evaluator.evaluate(input) } catch (e) { invalidCode = e.code }
          const pass = passed.verdict === 'pass' && passed.reason === 'tests green' && passed.evidence.length === 1 && store.verify(passed.evidence[0].hash) && failed.verdict === 'fail' && failed.evidence[0].hash === 'sha256:abc' && invalidCode === 'INVALID_EVALUATION' && subagents.disposed === 3
          return { pass, baseline: 'evaluator must supply its own evidence; invalid judge output accepted', cairnline: `passEvidence=${passed.evidence[0].hash.slice(0, 19)}… stored=${store.verify(passed.evidence[0].hash)}; failReason=${failed.reason}; invalidCode=${invalidCode}; disposed=${subagents.disposed}` }
        } finally { fs.rmSync(dir, { recursive: true, force: true }) }
      },
    },
    {
      id: 'dsh-adapters-driver-retry-e2e',
      title: 'MissionDriver with DSH subagent adapters retries a failed evaluation, feeds structured handoff to retry worker, completes with artifact-backed evidence',
      async run() {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cairnline-m2-dsh-driver-'))
        try {
          const store = new ArtifactStore({ dir: path.join(dir, 'artifacts') })
          const rt = new MissionRuntime({ clock: () => 1_000_000, artifacts: store })
          rt.createMission({ id: 'm1', goal: 'ship' }); rt.acceptPlan('m1', { tasks: [{ id: 'a', goal: 'implement feature', maxAttempts: 2 }] })
          rt.armMission('m1', { expectedRevision: rt.getMission('m1').revision }); rt.startMission('m1', { expectedRevision: rt.getMission('m1').revision })
          const workerAgent = new FakeSubagents(async (req, i) => ({ stopReason: 'completed', output: [{ type: 'text', text: `worker run ${i}` }], structured: { output: { try: i }, checkpoint: { sessionSeq: i * 10, workspaceCommit: `commit-${i}` }, handoff: { done: ['scaffold'], remaining: i === 1 ? ['fix test'] : [], nextSteps: ['run tests'] } } }))
          let evalCalls = 0
          const evaluatorAgent = new FakeSubagents(async () => { evalCalls++; if (evalCalls === 1) return { stopReason: 'completed', output: [], structured: { verdict: 'fail', reason: 'unit tests red', evidence: [{ hash: 'sha256:ignore', note: 'failed run log' }] } }; return { stopReason: 'completed', output: [{ type: 'text', text: 'all checks passed' }], structured: { verdict: 'pass', reason: 'all checks passed' } } })
          const worker = new DshSubagentWorkerAdapter({ subagents: workerAgent, parent: { id: 'lead' } })
          const evaluator = new DshSubagentEvaluator({ subagents: evaluatorAgent, parent: { id: 'lead' }, artifacts: store })
          const result = await new MissionDriver({ runtime: rt }).runUntilIdle('m1', { worker, evaluator })
          const state = rt.getState('m1')
          const pass = result.status === 'completed' && result.steps === 2 && result.retries === 1 && workerAgent.calls.length === 2 && evaluatorAgent.calls.length === 2 && workerAgent.disposed === 2 && evaluatorAgent.disposed === 2 && /Previous verification failure: unit tests red/.test(workerAgent.calls[1].prompt) && /Done:\n- scaffold/.test(workerAgent.calls[1].prompt) && state.attempts[0].status === 'failed' && state.attempts[1].status === 'settled' && state.evaluations[1].verdict === 'pass' && store.verify(state.evaluations[1].evidence[0].hash)
          return { pass, baseline: 'manual orchestration only; no real activation lifecycle', cairnline: `status=${result.status}; steps=${result.steps}; retries=${result.retries}; workerActivations=${workerAgent.calls.length}; evaluatorActivations=${evaluatorAgent.calls.length}; handoffDelivered=${/unit tests red/.test(workerAgent.calls[1].prompt)}; evidenceVerified=${store.verify(state.evaluations[1].evidence[0].hash)}` }
        } finally { fs.rmSync(dir, { recursive: true, force: true }) }
      },
    },
  ],
}
