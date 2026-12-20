// SPDX-License-Identifier: MIT
// ADR-0069/0071: MissionDriver automatically captures worker/evaluator failures into the proposal pipeline.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MissionRuntime } from '../src/mission/runtime.js'
import { MissionDriver, FunctionWorkerAdapter, FunctionEvaluator } from '../src/mission/driver.js'
import { ProposalPipeline } from '../src/learning/proposals.js'

const setup = (t) => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cairnline-driver-proposal-')); t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }) } catch {} }); let now = 1000; const rt = new MissionRuntime({ file: path.join(dir, 'mission.jsonl'), clock: () => now }); const pipe = new ProposalPipeline({ file: path.join(dir, 'proposals.json'), clock: () => now }); rt.createMission({ id: 'm', goal: 'g' }); rt.acceptPlan('m', { tasks: [{ id: 't', goal: 'do', maxAttempts: 1 }] }); rt.armMission('m', { expectedRevision: rt.getMission('m').revision }); rt.startMission('m', { expectedRevision: rt.getMission('m').revision }); return { rt, pipe } }

test('MissionDriver captures a worker failure as a pending proposal without auto-applying it', async (t) => {
  const { rt, pipe } = setup(t); const driver = new MissionDriver({ runtime: rt, proposalPipeline: pipe }); const worker = new FunctionWorkerAdapter({ id: 'broken-worker', run: async () => { const e = new Error('tool exit code 127: command not found'); e.classification = 'permanent'; throw e } }); const evaluator = new FunctionEvaluator({ id: 'ev', evaluate: async () => ({ verdict: 'pass' }) })
  const r = await driver.runUntilIdle('m', { worker, evaluator }); assert.equal(r.workerErrors, 1); assert.equal(pipe.status().failures, 1); const p = pipe.list({ status: 'pending_review' })[0]; assert.equal(p.category, 'tool-misuse'); assert.equal(p.kind, 'skill-draft'); assert.equal(p.applied, false); assert.equal(p.failureIds.length, 1); assert.ok(p.evidence.some((e) => e.category === 'worker-error')); assert.equal(p.targetVersion, 'broken-worker')
})

test('MissionDriver captures a failing evaluation verdict with its evidence and task goal', async (t) => {
  const { rt, pipe } = setup(t); const driver = new MissionDriver({ runtime: rt, proposalPipeline: pipe }); const worker = new FunctionWorkerAdapter({ id: 'w', run: async () => ({ output: { ok: false } }) }); const evaluator = new FunctionEvaluator({ id: 'ev', evaluate: async () => ({ verdict: 'fail', reason: 'acceptance requirement not met', evidence: [{ hash: 'sha256:bad' }] }) })
  const r = await driver.runUntilIdle('m', { worker, evaluator }); assert.equal(r.status, 'failed'); assert.equal(pipe.status().failures, 1); const p = pipe.list({ status: 'pending_review' })[0]; assert.equal(p.category, 'spec-misunderstanding'); assert.equal(p.kind, 'eval-case'); assert.deepEqual(p.evidence, [{ hash: 'sha256:bad' }]); assert.equal(p.draft.case.goal, 'do'); assert.ok(p.draft.case.rubric[0].includes('acceptance requirement')); assert.equal(p.applied, false)
})
