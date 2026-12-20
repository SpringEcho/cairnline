// SPDX-License-Identifier: MIT
// M2 opt-in execution/evaluation role sub-accounts (ADR-0005 / ADR-0023).
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { BudgetLedger } from '../src/budget/ledger.js'
import { MissionBudgetCoordinator } from '../src/runtime/mission-budget.js'
import { MissionRuntime } from '../src/mission/runtime.js'

function tempDir(t, prefix = 'roles') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `cairnline-${prefix}-`))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('roleBudgets splits mission limits into protected execution/evaluation child accounts and binds sessions under roles', (t) => {
  const dir = tempDir(t)
  const ledger = new BudgetLedger()
  const coordinator = new MissionBudgetCoordinator({
    ledger, file: path.join(dir, 'missions.json'),
    roleBudgets: true, executionShare: 0.85, evaluationShare: 0.15,
  })
  const created = coordinator.createMission('m-role', { limits: { tokensIn: 1000, tokensOut: 200 } })
  assert.equal(created.accountId, 'mission:m-role:total')
  assert.deepEqual(created.roleAccounts, { execution: 'mission:m-role:execution', evaluation: 'mission:m-role:evaluation' })
  const execution = ledger.accounts.get('mission:m-role:execution')
  const evaluation = ledger.accounts.get('mission:m-role:evaluation')
  assert.deepEqual(execution.limits, { tokensIn: 850, tokensOut: 170 })
  assert.deepEqual(evaluation.limits, { tokensIn: 150, tokensOut: 30 })
  assert.equal(execution.parentId, 'mission:m-role:total'); assert.equal(evaluation.parentId, 'mission:m-role:total')
  const execBind = coordinator.bindSession('m-role', 'exec-session', { role: 'execution' })
  assert.equal(execBind.parentId, 'mission:m-role:execution')
  const evalBind = coordinator.bindSession('m-role', 'eval-session', { role: 'evaluation' })
  assert.equal(evalBind.parentId, 'mission:m-role:evaluation')
  // Execution can spend up to its 850-token subsidy, not into evaluation's 150.
  const overExec = ledger.reserve('session:exec-session', { tokensIn: 851 })
  assert.equal(overExec.ok, false); assert.equal(overExec.scopeAccountId, 'mission:m-role:execution')
  const execRes = ledger.reserve('session:exec-session', { tokensIn: 850 })
  assert.equal(execRes.ok, true); ledger.settle(execRes.reservationId, { tokensIn: 850 })
  // Evaluation retains its full 150 after execution spent 850.
  const evalRes = ledger.reserve('session:eval-session', { tokensIn: 150 })
  assert.equal(evalRes.ok, true); ledger.settle(evalRes.reservationId, { tokensIn: 150 })
  const mission = ledger.status('mission:m-role:total')
  assert.equal(mission.settled.tokensIn, 1000)
  assert.ok(mission.childAccountIds.includes('mission:m-role:execution'))
  assert.ok(mission.childAccountIds.includes('mission:m-role:evaluation'))
  // Mission total is exhausted, so even an execution child with a large local cap is bounded by the mission.
  assert.equal(ledger.reserve('session:exec-session', { tokensIn: 1 }).ok, false)
})

test('roleBudgets is opt-in: disabled coordinator keeps direct mission-total parenting; enabled record survives coordinator reload', (t) => {
  const dir = tempDir(t)
  const ledger = new BudgetLedger()
  const plain = new MissionBudgetCoordinator({ ledger, file: path.join(dir, 'plain.json') })
  plain.createMission('m-plain', { limits: { tokensIn: 1000 } })
  assert.equal(ledger.hasAccount('mission:m-plain:execution'), false)
  assert.equal(plain.bindSession('m-plain', 's-plain', { role: 'evaluation' }).parentId, 'mission:m-plain:total')
  assert.equal(ledger.hasAccount('mission:m-plain:evaluation'), false)

  const file = path.join(dir, 'roles.json')
  const first = new MissionBudgetCoordinator({ ledger, file, roleBudgets: true })
  first.createMission('m-persist', { limits: { tokensIn: 100 } })
  first.bindSession('m-persist', 's-exec', { role: 'execution' })
  // Reload coordinator without passing roleBudgets: persisted record drives role parenting.
  const reloaded = new MissionBudgetCoordinator({ ledger, file })
  assert.equal(reloaded.missions.get('m-persist').roleBudgets, true)
  assert.equal(reloaded.bindSession('m-persist', 's-eval', { role: 'evaluation' }).parentId, 'mission:m-persist:evaluation')
  assert.equal(ledger.accounts.get('session:s-eval').parentId, 'mission:m-persist:evaluation')
  assert.equal(reloaded.roleForSession('s-eval'), 'evaluation')
})

test('MissionRuntime passes mission limits to coordinator, binds workers under execution role and evaluator session under evaluation role', (t) => {
  const dir = tempDir(t)
  const ledger = new BudgetLedger()
  const coordinator = new MissionBudgetCoordinator({ ledger, file: path.join(dir, 'missions.json'), roleBudgets: true })
  const rt = new MissionRuntime({ budgetCoordinator: coordinator, clock: () => 1_000_000 })
  rt.createMission({ id: 'm-run', goal: 'role budgets', limits: { tokensIn: 1000, tokensOut: 200 } })
  assert.deepEqual(ledger.accounts.get('mission:m-run:execution').limits, { tokensIn: 850, tokensOut: 170 })
  assert.deepEqual(ledger.accounts.get('mission:m-run:evaluation').limits, { tokensIn: 150, tokensOut: 30 })
  rt.acceptPlan('m-run', { tasks: [{ id: 'a', goal: 'work', maxAttempts: 1 }] })
  rt.armMission('m-run', { expectedRevision: rt.getMission('m-run').revision })
  rt.startMission('m-run', { expectedRevision: rt.getMission('m-run').revision })
  const attempt = rt.claimTask('a', { workerId: 'w', sessionId: 'worker-role-session', missionId: 'm-run' })
  assert.equal(ledger.accounts.get('session:worker-role-session').parentId, 'mission:m-run:execution')
  assert.equal(rt.findActiveAttemptBySession('worker-role-session').id, attempt.id)
  // Explicit role session binding API.
  const bound = rt.bindRoleSession('m-run', 'eval-role-session', 'evaluation')
  assert.equal(bound.parentId, 'mission:m-run:evaluation')
  rt.submitAttempt(attempt.id, { epoch: attempt.epoch, output: { ok: true } })
  rt.recordEvaluation('a', { attemptId: attempt.id, epoch: attempt.epoch, verdict: 'pass', evidence: [{ hash: 'sha256:role' }], evaluatorSessionId: 'eval-direct-session' })
  assert.equal(ledger.accounts.get('session:eval-direct-session').parentId, 'mission:m-run:evaluation')
  assert.equal(coordinator.roleForSession('eval-direct-session'), 'evaluation')
  assert.equal(rt.getMission('m-run').status, 'completed')
  assert.equal(coordinator.missionIdForSession('worker-role-session'), 'm-run')
  const mStatus = ledger.status('mission:m-run:total')
  assert.ok(mStatus.childAccountIds.includes('mission:m-run:execution') && mStatus.childAccountIds.includes('mission:m-run:evaluation'))
})
