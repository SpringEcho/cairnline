// SPDX-License-Identifier: MIT
// ADR-0093: verifier-driven retry — structured evaluator failure evidence is
// carried in the handoff and delivered to the next attempt; a pass stops retries.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MissionRuntime } from '../src/mission/runtime.js'
import { MissionDriver, FunctionWorkerAdapter, FunctionEvaluator } from '../src/mission/driver.js'
import { buildHandoff, formatHandoff } from '../src/mission/handoff.js'

const tempDir = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cairnline-verify-retry-')); t.after(() => { try { fs.rmSync(d, { recursive: true, force: true }) } catch {} }); return d }
const setupMission = (dir, id) => {
  const rt = new MissionRuntime({ file: path.join(dir, 'mission', 'events.jsonl') })
  rt.createMission({ id, goal: 'make add(2,3) return 5 and pass check.mjs' })
  rt.acceptPlan(id, { tasks: [{ id: 'fix', goal: 'Fix math.js so check.mjs passes', deps: [] }], expectedRevision: rt.getMission(id).revision })
  rt.armMission(id, { expectedRevision: rt.getMission(id).revision })
  rt.startMission(id, { expectedRevision: rt.getMission(id).revision })
  return rt
}
const evaluator = new FunctionEvaluator({
  id: 'check-evaluator',
  evaluate: ({ attempt }) => attempt.output?.fixed
    ? { verdict: 'pass', evidence: [{ hash: 'ev-pass-1', note: 'check.mjs passes: add(2,3)=5' }], reason: 'verified by check.mjs' }
    : { verdict: 'fail', reason: 'check.mjs failed: add(2,3) expected 5 got -1', evidence: [{ note: 'test:check.mjs#L2 expected 5 got -1', ref: 'test:check.mjs#L2', category: 'test-failure', expected: 5, actual: -1 }] },
})

test('runUntilIdle delivers the previous evaluator failure evidence to the next attempt and stops on pass', async (t) => {
  const dir = tempDir(t); const rt = setupMission(dir, 'm-retry-seq'); const calls = []
  const worker = new FunctionWorkerAdapter({ id: 'fixer', run: async (input) => { calls.push({ attempt: structuredClone(input.attempt), handoff: input.handoff == null ? null : structuredClone(input.handoff), verificationFeedback: input.verificationFeedback == null ? null : structuredClone(input.verificationFeedback) }); return calls.length === 1 ? { output: { attempt: 1, fixed: false } } : { output: { attempt: 2, fixed: true } } } })
  const driver = new MissionDriver({ runtime: rt })
  const result = await driver.runUntilIdle('m-retry-seq', { worker, evaluator, maxSteps: 10 })
  assert.equal(result.status, 'completed')
  assert.equal(result.workerRuns, 2); assert.equal(result.evaluations, 2); assert.equal(result.retries, 1); assert.equal(result.feedbackDeliveries, 1)
  assert.equal(calls.length, 2)
  assert.equal(calls[0].verificationFeedback, null, 'first attempt has no feedback')
  assert.ok(calls[0].handoff === null || calls[0].handoff?.failure == null)
  const fb = calls[1].verificationFeedback
  assert.ok(fb, 'second attempt receives verification feedback')
  assert.equal(fb.reason, 'check.mjs failed: add(2,3) expected 5 got -1')
  assert.equal(fb.evaluatorId, 'check-evaluator')
  assert.equal(fb.evidence[0].note, 'test:check.mjs#L2 expected 5 got -1')
  assert.equal(fb.evidence[0].ref, 'test:check.mjs#L2'); assert.equal(fb.evidence[0].category, 'test-failure')
  // The same structured failure is present on the worker handoff and renders for prompt injection.
  assert.equal(calls[1].handoff.failure.evidence[0].note, fb.evidence[0].note)
  const rendered = formatHandoff(calls[1].handoff)
  assert.match(rendered, /Previous verification failure: check\.mjs failed: add\(2,3\) expected 5 got -1/)
  assert.match(rendered, /Verification failure evidence:/); assert.match(rendered, /test:check\.mjs#L2 expected 5 got -1/)
  // The passing evaluation ends the task and no further attempt is made.
  assert.equal(rt.listTasks('m-retry-seq')[0].status, 'done')
  assert.deepEqual(result.trace.map((x) => x.verdict), ['fail', 'pass'])
})

test('runParallel delivers verifier feedback identically and stops after the passing attempt', async (t) => {
  const dir = tempDir(t); const rt = setupMission(dir, 'm-retry-par'); const calls = []
  const worker = new FunctionWorkerAdapter({ id: 'fixer', run: async (input) => { calls.push({ attempt: structuredClone(input.attempt), handoff: input.handoff == null ? null : structuredClone(input.handoff), verificationFeedback: input.verificationFeedback == null ? null : structuredClone(input.verificationFeedback) }); return calls.length === 1 ? { output: { attempt: 1, fixed: false } } : { output: { attempt: 2, fixed: true } } } })
  const driver = new MissionDriver({ runtime: rt })
  const result = await driver.runParallel('m-retry-par', { worker, evaluator, concurrency: 2, maxSteps: 10 })
  assert.equal(result.status, 'completed'); assert.equal(result.workerRuns, 2); assert.equal(result.evaluations, 2); assert.equal(result.feedbackDeliveries, 1)
  assert.equal(calls[0].verificationFeedback, null)
  assert.equal(calls[1].verificationFeedback.reason, 'check.mjs failed: add(2,3) expected 5 got -1')
  assert.equal(calls[1].verificationFeedback.evidence[0].actual, -1)
  assert.equal(rt.listTasks('m-retry-par')[0].status, 'done')
})

test('buildHandoff exposes compact failure evidence while keeping opaque evidence refs', () => {
  const mission = { id: 'm1' }; const task = { id: 't1', goal: 'g' }; const attempt = { id: 'a1', epoch: 1, status: 'failed', output: { x: 1 } }
  const ev = { evaluationId: 'e1', attemptId: 'a1', taskId: 't1', verdict: 'fail', reason: 'tests failed', evaluatorId: 'ev', evidence: [{ hash: 'h1', note: 'assert x==2', ref: 'test:t1', extraSecret: 'not-copied' }, 'plain-note'] }
  const h = buildHandoff({ mission, task, attempt, evaluations: [ev] })
  assert.equal(h.failure.reason, 'tests failed'); assert.equal(h.failure.evaluatorId, 'ev'); assert.equal(h.failure.evidence.length, 2)
  assert.equal(h.failure.evidence[0].note, 'assert x==2'); assert.equal(h.failure.evidence[0].extraSecret, undefined); assert.equal(h.failure.evidence[1], 'plain-note')
  assert.deepEqual(h.evidenceRefs, ['h1'])
  // Passing evaluation produces no failure block.
  const ok = buildHandoff({ mission, task, attempt: { ...attempt, status: 'submitted' }, evaluations: [{ ...ev, verdict: 'pass' }] })
  assert.equal(ok.failure, null)
})
