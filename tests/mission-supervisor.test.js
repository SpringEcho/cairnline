// SPDX-License-Identifier: MIT
// M2 MissionSupervisor tests (ADR-0025): budget auto-resume, non-budget blocks untouched, orphan recovery + drive.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { BudgetLedger } from '../src/budget/ledger.js'
import { MissionBudgetCoordinator } from '../src/runtime/mission-budget.js'
import { MissionRuntime } from '../src/mission/runtime.js'
import { MissionSupervisor } from '../src/mission/supervisor.js'
import { FunctionWorkerAdapter, FunctionEvaluator } from '../src/mission/driver.js'

function tmp(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `cairnline-supervisor-${prefix}-`))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

function runningMission(rt, id = 'm1', task = true) {
  rt.createMission({ id, goal: 'supervised' })
  rt.acceptPlan(id, { tasks: task ? [{ id: 'a', goal: 'work', maxAttempts: 2 }] : [] })
  rt.armMission(id, { expectedRevision: rt.getMission(id).revision })
  rt.startMission(id, { expectedRevision: rt.getMission(id).revision })
}

test('MissionSupervisor auto-resumes a budget-blocked mission only after the failing bucket has headroom', async (t) => {
  const dir = tmp(t, 'budget')
  const ledger = new BudgetLedger()
  const coordinator = new MissionBudgetCoordinator({ ledger, file: path.join(dir, 'missions.json'), roleBudgets: true })
  const rt = new MissionRuntime({ budgetCoordinator: coordinator, clock: () => 1000 })
  rt.createMission({ id: 'm1', goal: 'supervised', limits: { tokensIn: 1000, tokensOut: 20000 } })
  rt.acceptPlan('m1', { tasks: [{ id: 'a', goal: 'work', maxAttempts: 2 }] })
  rt.armMission('m1', { expectedRevision: rt.getMission('m1').revision }); rt.startMission('m1', { expectedRevision: rt.getMission('m1').revision })
  coordinator.bindSession('m1', 'eval-s', { role: 'evaluation' })
  const reserved = ledger.reserve('session:eval-s', { tokensIn: 150 })
  ledger.settle(reserved.reservationId, { tokensIn: 150 })
  rt.blockMissionForBudget('m1', { reason: 'evaluator-budget-exhausted', details: { bucket: 'tokensIn', scopeAccountId: 'mission:m1:evaluation' } })
  const supervisor = new MissionSupervisor({ runtime: rt, clock: () => 2000 })
  assert.equal(supervisor.budgetRecovered(rt.getMission('m1')), false, 'bucket at limit is not recovered')
  let tick = await supervisor.tick({ now: 2000 })
  assert.deepEqual(tick.resumed, [])
  assert.equal(rt.getMission('m1').status, 'blocked')
  // Human/workflow raises the evaluation role limit; headroom now exists.
  ledger.setLimits('mission:m1:evaluation', { tokensIn: 300, tokensOut: 3000 })
  assert.equal(supervisor.budgetRecovered(rt.getMission('m1')), true)
  tick = await supervisor.tick({ now: 3000 })
  assert.deepEqual(tick.resumed, ['m1'])
  assert.equal(rt.getMission('m1').status, 'running'); assert.equal(rt.getMission('m1').blockedReason, null)
  // Timer start/stop is idempotent and unref'd.
  assert.equal(supervisor.start({ intervalMs: 1000 }), true)
  assert.equal(supervisor.start({ intervalMs: 1000 }), false)
  assert.equal(supervisor.stop(), true); assert.equal(supervisor.stop(), false)
})

test('MissionSupervisor never auto-resumes non-budget blocked or malformed budget-blocked missions', async (t) => {
  const dir = tmp(t, 'no-resume')
  const ledger = new BudgetLedger()
  const rt = new MissionRuntime({ clock: () => 1000 })
  runningMission(rt, 'm-human')
  rt.blockMission('m-human', { reason: 'needs-human', expectedRevision: rt.getMission('m-human').revision })
  runningMission(rt, 'm-malformed')
  rt.blockMissionForBudget('m-malformed', { reason: 'evaluator-budget-exhausted', details: null })
  // A terminal mission is never resumed even if it somehow had a budget block reason.
  runningMission(rt, 'm-cancelled')
  rt.cancelMission('m-cancelled', { expectedRevision: rt.getMission('m-cancelled').revision })
  const supervisor = new MissionSupervisor({ runtime: rt, ledger })
  const tick = await supervisor.tick({ now: 2000 })
  assert.deepEqual(tick.resumed, [])
  assert.equal(rt.getMission('m-human').status, 'blocked'); assert.equal(rt.getMission('m-human').blockedReason, 'needs-human')
  assert.equal(rt.getMission('m-malformed').status, 'blocked')
  assert.equal(rt.getMission('m-cancelled').status, 'cancelled')
  // Budget reason without a ledger/known scope cannot be verified -> not resumed.
  rt.blockMissionForBudget('m-human', { reason: 'budget-exhausted' })
  assert.equal(supervisor.budgetRecovered(rt.getMission('m-malformed')), false)
})

test('MissionSupervisor tick recovers an orphaned attempt and then drives the mission to completion', async () => {
  let now = 1_000_000
  const rt = new MissionRuntime({ clock: () => now, leaseTtlMs: 500 })
  runningMission(rt, 'm1')
  const old = rt.claimTask('a', { workerId: 'old-worker', sessionId: 'old-session' })
  assert.equal(old.status, 'active')
  now += 600
  const worker = new FunctionWorkerAdapter({ id: 'supervised-worker', run: async ({ task, attempt }) => ({ output: { task: task.id, epoch: attempt.epoch, ok: true } }) })
  const evaluator = new FunctionEvaluator({ id: 'supervised-evaluator', evaluate: async ({ attempt }) => ({ verdict: 'pass', evidence: [{ hash: `sha256:${attempt.id}` }] }) })
  const supervisor = new MissionSupervisor({ runtime: rt, clock: () => now })
  const tick = await supervisor.tick({ worker, evaluator, now })
  assert.equal(tick.recovered, 1)
  assert.deepEqual(tick.recoveredAttemptIds, [old.id])
  assert.equal(tick.driven.length, 1)
  assert.equal(tick.driven[0].missionId, 'm1'); assert.equal(tick.driven[0].status, 'completed')
  assert.equal(tick.errors.length, 0)
  const state = rt.getState('m1')
  assert.equal(state.mission.status, 'completed')
  assert.equal(state.attempts[0].status, 'orphaned')
  assert.equal(state.attempts[1].status, 'settled'); assert.equal(state.attempts[1].epoch, 2)
  assert.equal(state.tasks[0].status, 'done'); assert.equal(state.tasks[0].attemptCount, 2)
})

test('MissionSupervisor drives multiple missions with the same task id independently', async () => {
  const rt = new MissionRuntime({ clock: () => 1_000_000 })
  runningMission(rt, 'm-fail'); runningMission(rt, 'm-ok')
  const worker = new FunctionWorkerAdapter({ id: 'w', run: async ({ missionId }) => {
    if (missionId === 'm-fail') { const e = new Error('permanent failure'); e.classification = 'permanent'; throw e }
    return { output: { ok: true } }
  } })
  const evaluator = new FunctionEvaluator({ id: 'ev', evaluate: async () => ({ verdict: 'pass', evidence: [{ hash: 'sha256:x' }] }) })
  const tick = await new MissionSupervisor({ runtime: rt }).tick({ worker, evaluator })
  void tick
  // The failed mission's task 'a' must not shadow m-ok's task 'a' during evaluation.
  assert.equal(rt.getMission('m-fail').status, 'failed')
  assert.equal(rt.getMission('m-ok').status, 'completed')
  assert.equal(rt.getState('m-ok').tasks[0].status, 'done')
  assert.equal(rt.getState('m-fail').tasks[0].status, 'failed')
})
