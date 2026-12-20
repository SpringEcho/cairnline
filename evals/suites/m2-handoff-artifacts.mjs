// SPDX-License-Identifier: MIT
// M2 ArtifactStore + structured Handoff fixtures (ADR-0018).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ArtifactStore } from '../../src/mission/artifacts.js'
import { MissionRuntime } from '../../src/mission/runtime.js'
import { MissionDriver, FunctionWorkerAdapter, FunctionEvaluator } from '../../src/mission/driver.js'
import { formatHandoff } from '../../src/mission/handoff.js'

function setupRuntime(options = {}) {
  const rt = new MissionRuntime({ clock: () => 1_000_000, ...options })
  rt.createMission({ id: 'm1', goal: 'ship' })
  rt.acceptPlan('m1', { tasks: [{ id: 'a', goal: 'implement', maxAttempts: 2 }] })
  rt.armMission('m1', { expectedRevision: rt.getMission('m1').revision })
  rt.startMission('m1', { expectedRevision: rt.getMission('m1').revision })
  return rt
}

export default {
  name: 'm2-handoff-artifacts',
  version: '0.1.0',
  fixtures: [
    {
      id: 'artifact-store-integrity',
      title: 'ArtifactStore deduplicates by sha256, persists across reload and detects tampering',
      async run() {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cairnline-m2-artifacts-'))
        try {
          const store = new ArtifactStore({ dir: path.join(dir, 'artifacts') })
          const first = store.put('evidence body', { mediaType: 'text/plain' })
          const again = store.put('evidence body')
          const reopened = new ArtifactStore({ dir: path.join(dir, 'artifacts') })
          const validBefore = reopened.verify(first.ref)
          fs.writeFileSync(first.path, 'tampered')
          const detected = reopened.verify(first.ref) === false
          const pass = /^sha256:[a-f0-9]{64}$/.test(first.ref) && again.ref === first.ref && validBefore && reopened.has(first.ref) && detected && reopened.list().length === 1
          return { pass, baseline: 'no content-addressed evidence store; tampering undetectable', cairnline: `ref=${first.ref.slice(0, 19)}… size=${first.size}; dedup=${again.ref === first.ref}; reloadVerify=${validBefore}; tamperDetected=${detected}` }
        } finally { fs.rmSync(dir, { recursive: true, force: true }) }
      },
    },
    {
      id: 'runtime-verifies-checkpoints-evidence',
      title: 'MissionRuntime rejects checkpoint with missing artifact and pass evidence with unknown hash; accepts verified artifacts',
      async run() {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cairnline-m2-verify-'))
        try {
          const store = new ArtifactStore({ dir: path.join(dir, 'artifacts') })
          const rt = setupRuntime({ artifacts: store })
          const att = rt.claimTask('a', { workerId: 'w' })
          let badCheckpoint = false
          try { rt.submitAttempt(att.id, { epoch: att.epoch, checkpoint: { sessionSeq: 1, artifactRefs: [`sha256:${'0'.repeat(64)}`] } }) } catch (e) { badCheckpoint = e.code === 'CHECKPOINT_CORRUPT' }
          const stillActive = rt.getAttempt(att.id).status === 'active'
          const cp = store.put('snapshot'); const ev = store.put('test log')
          rt.submitAttempt(att.id, { epoch: att.epoch, checkpoint: { sessionSeq: 1, workspaceCommit: 'abc', artifactRefs: [cp.ref] } })
          let badEvidence = false
          try { rt.recordEvaluation('a', { attemptId: att.id, epoch: att.epoch, verdict: 'pass', evidence: [{ hash: `sha256:${'f'.repeat(64)}` }] }) } catch (e) { badEvidence = e.code === 'EVIDENCE_NOT_FOUND' }
          const stillSubmitted = rt.listTasks('m1')[0].status === 'submitted'
          rt.recordEvaluation('a', { attemptId: att.id, epoch: att.epoch, verdict: 'pass', evidence: [{ hash: ev.ref }] })
          const pass = badCheckpoint && stillActive && badEvidence && stillSubmitted && rt.getMission('m1').status === 'completed' && rt.getAttempt(att.id).status === 'settled'
          return { pass, baseline: 'corrupt checkpoint / missing evidence accepted', cairnline: `badCheckpoint=${badCheckpoint} rejectedWithoutStateChange=${stillActive}; badEvidence=${badEvidence} rejectedWithoutStateChange=${stillSubmitted}; final=${rt.getMission('m1').status}` }
        } finally { fs.rmSync(dir, { recursive: true, force: true }) }
      },
    },
    {
      id: 'driver-structured-handoff-retry',
      title: 'Retry worker receives structured handoff derived from failed attempt (done/remaining/decisions/failure/checkpoint/evidence refs)',
      async run() {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cairnline-m2-handoff-'))
        try {
          const store = new ArtifactStore({ dir: path.join(dir, 'artifacts') })
          const rt = setupRuntime({ artifacts: store })
          const seen = []
          let evalCalls = 0
          const evidence = store.put('verification passed on retry')
          const worker = new FunctionWorkerAdapter({ id: 'w', run: async ({ attempt, handoff }) => {
            seen.push(handoff)
            return { output: { implementation: `try-${attempt.epoch}` }, checkpoint: { sessionSeq: attempt.epoch * 10, workspaceCommit: `commit-${attempt.epoch}` }, handoff: { done: ['scaffold'], remaining: ['fix assertion'], decisions: ['plan A'], nextSteps: ['rerun tests'], pitfalls: ['flaky fixture 2'] } }
          } })
          const evaluator = new FunctionEvaluator({ id: 'ev', evaluate: async () => {
            if (++evalCalls === 1) return { verdict: 'fail', reason: 'assertion mismatch at line 12' }
            return { verdict: 'pass', evidence: [{ hash: evidence.ref }] }
          } })
          const result = await new MissionDriver({ runtime: rt }).runUntilIdle('m1', { worker, evaluator })
          const h = seen[1]
          const attempts = rt.listAttempts('m1')
          const text = formatHandoff(h)
          const pass = result.status === 'completed' && result.steps === 2 && seen[0] === null && h?.schemaVersion === 1 && h.fromAttemptId === attempts[0].id && h.fromEpoch === 1 && h.failure?.reason === 'assertion mismatch at line 12' && h.done[0] === 'scaffold' && h.remaining[0] === 'fix assertion' && h.decisions[0] === 'plan A' && h.nextSteps[0] === 'rerun tests' && h.pitfalls[0] === 'flaky fixture 2' && h.checkpoint?.sessionSeq === 10 && h.output?.implementation === 'try-1' && text.includes('Previous verification failure: assertion mismatch at line 12') && text.includes('Done:\n- scaffold')
          return { pass, baseline: 'retry starts from scratch with no structured failure context', cairnline: `status=${result.status}; steps=${result.steps}; handoffFromEpoch=${h?.fromEpoch}; failure="${h?.failure?.reason}"; formattedChars=${text.length}` }
        } finally { fs.rmSync(dir, { recursive: true, force: true }) }
      },
    },
    {
      id: 'handoff-format-deterministic',
      title: 'formatHandoff renders a compact deterministic prompt section and handles null',
      async run() {
        const rt = setupRuntime()
        const att = rt.claimTask('a', { workerId: 'w' })
        rt.submitAttempt(att.id, { epoch: att.epoch, checkpoint: { sessionSeq: 7 }, handoff: { done: ['a'], remaining: ['b'], decisions: ['d'], nextSteps: ['n'], pitfalls: ['p'] } })
        rt.recordEvaluation('a', { attemptId: att.id, epoch: att.epoch, verdict: 'fail', reason: 'unit tests red' })
        const h = rt.buildHandoffForTask('a', { missionId: 'm1' })
        const text = formatHandoff(h)
        const pass = text.startsWith('## Handoff for task a (from attempt att_') && text.includes('Goal: implement') && text.includes('Done:\n- a') && text.includes('Remaining:\n- b') && text.includes('Decisions:\n- d') && text.includes('Next steps:\n- n') && text.includes('Pitfalls:\n- p') && text.includes('Previous verification failure: unit tests red') && text.includes('Checkpoint: {"sessionSeq":7}') && formatHandoff(null) === ''
        return { pass, baseline: 'raw conversation must be replayed for retries', cairnline: `formattedChars=${text.length}; sections=done/remaining/decisions/next/pitfalls/failure/checkpoint; nullEmpty=${formatHandoff(null) === ''}` }
      },
    },
  ],
}
