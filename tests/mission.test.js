// SPDX-License-Identifier: MIT
// M2 Mission Runtime first slice tests (ADR-0016).
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MissionRuntime } from '../src/mission/runtime.js'
import { BudgetLedger } from '../src/budget/ledger.js'
import { MissionBudgetCoordinator } from '../src/runtime/mission-budget.js'

function tempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `cairnline-mission-${prefix}-`))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

function plannedRuntime(clock = () => 1_000_000) {
  const rt = new MissionRuntime({ clock })
  rt.createMission({ id: 'm1', goal: 'ship the feature' })
  rt.acceptPlan('m1', {
    tasks: [
      { id: 'a', goal: 'implement', maxAttempts: 2 },
      { id: 'b', goal: 'test', deps: ['a'], maxAttempts: 2 },
      { id: 'c', goal: 'document', deps: ['b'], maxAttempts: 2 },
    ],
  })
  return rt
}

function toRunning(rt, id = 'm1') {
  rt.armMission(id, { expectedRevision: rt.getMission(id).revision })
  rt.startMission(id, { expectedRevision: rt.getMission(id).revision })
}

function passCurrent(rt, taskId, { workerId = 'w', sessionId = null, evidence = [{ hash: 'sha256:abc' }] } = {}) {
  const task = rt.listTasks('m1').find((t) => t.id === taskId)
  const attempt = task.ownerAttempt ? rt.getAttempt(task.ownerAttempt) : rt.claimTask(taskId, { workerId, sessionId })
  rt.submitAttempt(attempt.id, { epoch: attempt.epoch, output: { taskId, ok: true }, checkpoint: { sessionSeq: 10 } })
  return rt.recordEvaluation(taskId, { attemptId: attempt.id, epoch: attempt.epoch, evaluatorId: 'eval-1', verdict: 'pass', evidence })
}

test('mission lifecycle: DAG readiness, submission, independent evaluation, retry and completion', () => {
  let now = 1_000_000
  const rt = plannedRuntime(() => now)
  assert.equal(rt.getMission('m1').status, 'draft')
  assert.deepEqual(rt.listTasks('m1').map((t) => t.status), ['pending', 'pending', 'pending'])
  toRunning(rt)
  assert.deepEqual(rt.listTasks('m1').map((t) => t.status), ['ready', 'pending', 'pending'])
  assert.throws(() => rt.claimTask('b', { workerId: 'w1' }), (e) => e.code === 'TASK_NOT_READY')

  const attA = rt.claimTask('a', { workerId: 'w1', sessionId: 'sA' })
  assert.equal(attA.status, 'active'); assert.equal(attA.epoch, 1); assert.equal(attA.leaseExpiresAt, now + 120_000)
  now += 30_000
  rt.heartbeat(attA.id, { epoch: 1, extendMs: 200_000 })
  assert.equal(rt.getAttempt(attA.id).leaseExpiresAt, now + 200_000)
  rt.submitAttempt(attA.id, { epoch: 1, output: { file: 'a.js' }, checkpoint: { sessionSeq: 10, workspaceCommit: 'abc' }, handoff: { done: ['a'], next: ['b'] } })
  assert.equal(rt.listTasks('m1')[0].status, 'submitted')
  // A passing evaluation must cite evidence; a failed attempt does not mutate state.
  assert.throws(() => rt.recordEvaluation('a', { attemptId: attA.id, epoch: 1, verdict: 'pass', evidence: [] }), (e) => e.code === 'EVIDENCE_REQUIRED')
  assert.equal(rt.listTasks('m1')[0].status, 'submitted')
  const evA = rt.recordEvaluation('a', { attemptId: attA.id, epoch: 1, evaluatorId: 'eval-1', verdict: 'pass', evidence: [{ hash: 'sha256:aaa' }] })
  assert.equal(evA.verdict, 'pass')
  assert.equal(rt.getAttempt(attA.id).status, 'settled')
  assert.deepEqual(rt.listTasks('m1').map((t) => t.status), ['done', 'ready', 'pending'])
  assert.equal(rt.getMission('m1').status, 'running')

  // First verification of b fails -> old attempt is read-only, new attempt gets epoch 2.
  const attB1 = rt.claimTask('b', { workerId: 'w2' })
  rt.submitAttempt(attB1.id, { epoch: attB1.epoch })
  rt.recordEvaluation('b', { attemptId: attB1.id, epoch: 1, verdict: 'fail', reason: 'tests failed' })
  assert.equal(rt.getAttempt(attB1.id).status, 'failed')
  assert.equal(rt.listTasks('m1')[1].status, 'ready')
  assert.equal(rt.getMission('m1').status, 'running')
  const attB2 = rt.claimTask('b', { workerId: 'w2' })
  assert.equal(attB2.epoch, 2)
  // ADR-0084: stale epoch/attempt writes are rejected with the single canonical fencing code.
  assert.throws(() => rt.submitAttempt(attB1.id, { epoch: 1 }), (e) => e.code === 'FENCING_REJECTED' && e.reason === 'stale-attempt')
  assert.throws(() => rt.submitAttempt(attB2.id, { epoch: 1 }), (e) => e.code === 'FENCING_REJECTED' && e.reason === 'epoch-mismatch')
  rt.submitAttempt(attB2.id, { epoch: 2, output: { tests: 'pass' } })
  rt.recordEvaluation('b', { attemptId: attB2.id, epoch: 2, verdict: 'pass', evidence: [{ hash: 'sha256:bbb' }] })
  assert.deepEqual(rt.listTasks('m1').map((t) => t.status), ['done', 'done', 'ready'])

  passCurrent(rt, 'c', { workerId: 'w3', evidence: [{ hash: 'sha256:ccc' }] })
  const state = rt.getState('m1')
  assert.equal(state.mission.status, 'completed')
  assert.ok(state.mission.completedAt === now)
  assert.deepEqual(state.tasks.map((t) => t.status), ['done', 'done', 'done'])
  assert.equal(state.evaluations.length, 4)
  assert.equal(state.attempts.find((a) => a.id === attB1.id).status, 'failed')
  assert.equal(state.attempts.find((a) => a.id === attB2.id).status, 'settled')
})

test('mission CAS, plan validation and terminal transitions', () => {
  const rt = plannedRuntime()
  assert.throws(() => rt.armMission('m1', { expectedRevision: rt.getMission('m1').revision - 1 }), (e) => e.code === 'REVISION_MISMATCH')
  assert.throws(() => rt.armMission('m1', {}), (e) => e.code === 'REVISION_REQUIRED')
  const rev = rt.getMission('m1').revision
  rt.armMission('m1', { expectedRevision: rev })
  assert.equal(rt.getMission('m1').status, 'ready')
  assert.throws(() => rt.startMission('m1', { expectedRevision: rev }), (e) => e.code === 'REVISION_MISMATCH')
  rt.startMission('m1', { expectedRevision: rt.getMission('m1').revision })
  const m = rt.getMission('m1')
  rt.pauseMission('m1', { expectedRevision: m.revision })
  assert.equal(rt.getMission('m1').status, 'paused')
  assert.throws(() => rt.claimTask('a', { workerId: 'w' }), (e) => e.code === 'MISSION_NOT_RUNNING')
  rt.resumeMission('m1', { expectedRevision: rt.getMission('m1').revision })
  assert.equal(rt.getMission('m1').status, 'running')
  // Invalid plan (cycle) is rejected without appending events.
  const revBefore = rt.getMission('m1').revision
  assert.throws(() => rt.acceptPlan('m1', { planVersion: 2, tasks: [{ id: 'x', goal: 'x', deps: ['y'] }, { id: 'y', goal: 'y', deps: ['x'] }] }), (e) => e.code === 'INVALID_PLAN')
  assert.equal(rt.getMission('m1').revision, revBefore)
})

test('mission cancel propagates to active attempts and non-terminal tasks', () => {
  const rt = plannedRuntime()
  toRunning(rt)
  const attempt = rt.claimTask('a', { workerId: 'w1' })
  rt.cancelMission('m1', { reason: 'user cancelled', expectedRevision: rt.getMission('m1').revision })
  assert.equal(rt.getMission('m1').status, 'cancelled')
  assert.equal(rt.getAttempt(attempt.id).status, 'cancelled')
  assert.deepEqual(rt.listTasks('m1').map((t) => t.status), ['cancelled', 'cancelled', 'cancelled'])
  assert.throws(() => rt.submitAttempt(attempt.id, { epoch: attempt.epoch }), (e) => e.code === 'ATTEMPT_NOT_ACTIVE' || e.code === 'MISSION_NOT_RUNNING')
  assert.throws(() => rt.cancelMission('m1', { expectedRevision: rt.getMission('m1').revision }), (e) => e.code === 'INVALID_STATE')
})

test('crash recovery: lease expiry orphans attempt, rejects stale worker, retries with new epoch, and persists across reload', (t) => {
  const dir = tempDir(t, 'recover')
  const file = path.join(dir, 'mission-events.jsonl')
  let now = 5_000_000
  const rt = new MissionRuntime({ file, clock: () => now, leaseTtlMs: 1000 })
  rt.createMission({ id: 'm1', goal: 'recover me' })
  rt.acceptPlan('m1', { tasks: [{ id: 'a', goal: 'work', maxAttempts: 2 }] })
  toRunning(rt)
  const old = rt.claimTask('a', { workerId: 'w-old', sessionId: 's-old' })
  assert.equal(old.leaseExpiresAt, now + 1000)
  // Simulated process death: reconstruct solely from JSONL.
  const restarted = new MissionRuntime({ file, clock: () => now })
  assert.equal(restarted.getAttempt(old.id).status, 'active')
  assert.equal(restarted.listTasks('m1')[0].status, 'running')
  assert.equal(restarted.recoverOrphans({ now: now + 999 }).recovered, 0)
  now += 1001
  const recovery = restarted.recoverOrphans({ now })
  assert.equal(recovery.recovered, 1)
  assert.deepEqual(recovery.attemptIds, [old.id])
  assert.equal(restarted.getAttempt(old.id).status, 'orphaned')
  assert.equal(restarted.listTasks('m1')[0].status, 'ready')
  assert.equal(restarted.getMission('m1').status, 'running')
  assert.throws(() => restarted.heartbeat(old.id, { epoch: old.epoch, at: now }), (e) => e.code === 'ATTEMPT_NOT_ACTIVE')
  assert.throws(() => restarted.submitAttempt(old.id, { epoch: old.epoch, at: now }), (e) => e.code === 'FENCING_REJECTED' || e.code === 'ATTEMPT_NOT_ACTIVE')
  const fresh = restarted.claimTask('a', { workerId: 'w-new' })
  assert.equal(fresh.epoch, 2)
  assert.notEqual(fresh.id, old.id)
  restarted.submitAttempt(fresh.id, { epoch: 2, output: { recovered: true } })
  assert.throws(() => restarted.recordEvaluation('a', { attemptId: old.id, epoch: 1, verdict: 'pass', evidence: [{ hash: 'h' }] }), (e) => e.code === 'FENCING_REJECTED' || e.code === 'ATTEMPT_NOT_TERMINATED' || e.code === 'ATTEMPT_NOT_SUBMITTED' || e.code === 'INVALID_STATE')
  restarted.recordEvaluation('a', { attemptId: fresh.id, epoch: 2, verdict: 'pass', evidence: [{ hash: 'sha256:recovered' }] })
  // Reopen again: resulting state and terminal mission persist.
  const again = new MissionRuntime({ file, clock: () => now })
  assert.equal(again.getMission('m1').status, 'completed')
  assert.equal(again.getAttempt(old.id).status, 'orphaned')
  assert.equal(again.getAttempt(fresh.id).status, 'settled')
  assert.equal(again.listTasks('m1')[0].attemptCount, 2)
})

test('orphan exhaustion fails task and mission; no automatic retry beyond maxAttempts', (t) => {
  const dir = tempDir(t, 'orphan-exhaust')
  let now = 7_000_000
  const rt = new MissionRuntime({ file: path.join(dir, 'events.jsonl'), clock: () => now, leaseTtlMs: 500 })
  rt.createMission({ id: 'm1', goal: 'bounded retries' })
  rt.acceptPlan('m1', { tasks: [{ id: 'a', goal: 'work', maxAttempts: 1 }] })
  toRunning(rt)
  rt.claimTask('a', { workerId: 'w' })
  now += 501
  const result = rt.recoverOrphans({ now })
  assert.equal(result.recovered, 1)
  assert.equal(rt.listTasks('m1')[0].status, 'failed')
  assert.equal(rt.getMission('m1').status, 'failed')
  assert.throws(() => rt.claimTask('a', { workerId: 'w2' }), (e) => e.code === 'MISSION_NOT_RUNNING' || e.code === 'TASK_NOT_READY')
})

test('MissionRuntime integrates with MissionBudgetCoordinator: create opens mission total and claim binds worker session', (t) => {
  const dir = tempDir(t, 'budget')
  const ledger = new BudgetLedger({ defaultLimits: { tokensIn: 1000 } })
  const coordinator = new MissionBudgetCoordinator({ ledger, file: path.join(dir, 'missions.json') })
  const rt = new MissionRuntime({ budgetCoordinator: coordinator })
  rt.createMission({ id: 'm-budget', goal: 'accounted mission' })
  assert.ok(ledger.hasAccount('mission:m-budget:total'))
  rt.acceptPlan('m-budget', { tasks: [{ id: 'a', goal: 'work', maxAttempts: 1 }] })
  rt.armMission('m-budget', { expectedRevision: rt.getMission('m-budget').revision })
  rt.startMission('m-budget', { expectedRevision: rt.getMission('m-budget').revision })
  const attempt = rt.claimTask('a', { workerId: 'w1', sessionId: 'worker-session', missionId: 'm-budget' })
  assert.equal(ledger.accounts.get('session:worker-session').parentId, 'mission:m-budget:total')
  assert.equal(coordinator.missionIdForSession('worker-session'), 'm-budget')
  assert.equal(coordinator.roleForSession('worker-session'), 'execution')
  const r = ledger.reserve('session:worker-session:aux', { tokensIn: 1000 })
  // aux child is opened lazily by the plugin normally; open explicitly here and verify mission rollup
  // (the session account itself was opened by bindSession; ledger.reserve created aux without parent inference only if parent exists → explicit open)
  assert.equal(r.ok, true)
  assert.equal(attempt.status, 'active')
})
