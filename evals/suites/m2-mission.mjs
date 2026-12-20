// SPDX-License-Identifier: MIT
// M2 Mission Runtime first-slice fixtures (ADR-0016): durable mission/task/attempt
// state machine, DAG retry, CAS, lease recovery and mission budget integration.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MissionRuntime } from '../../src/mission/runtime.js'
import { BudgetLedger } from '../../src/budget/ledger.js'
import { MissionBudgetCoordinator } from '../../src/runtime/mission-budget.js'

function planned(clock = () => 1_000_000) {
  const rt = new MissionRuntime({ clock })
  rt.createMission({ id: 'm1', goal: 'ship' })
  rt.acceptPlan('m1', { tasks: [{ id: 'a', goal: 'implement', maxAttempts: 2 }, { id: 'b', goal: 'test', deps: ['a'], maxAttempts: 2 }, { id: 'c', goal: 'document', deps: ['b'], maxAttempts: 2 }] })
  rt.armMission('m1', { expectedRevision: rt.getMission('m1').revision })
  rt.startMission('m1', { expectedRevision: rt.getMission('m1').revision })
  return rt
}

export default {
  name: 'm2-mission',
  version: '0.1.0',
  fixtures: [
    {
      id: 'mission-lifecycle-dag-retry',
      title: 'Mission DAG: ready tasks, attempt fencing, failed verification retries once, all-pass completes mission',
      async run() {
        const rt = planned()
        const a = rt.claimTask('a', { workerId: 'w1', sessionId: 'sa' })
        rt.submitAttempt(a.id, { epoch: a.epoch, output: { file: 'a' } })
        rt.recordEvaluation('a', { attemptId: a.id, epoch: a.epoch, verdict: 'pass', evidence: [{ hash: 'sha256:a' }] })
        const b1 = rt.claimTask('b', { workerId: 'w2' })
        rt.submitAttempt(b1.id, { epoch: b1.epoch })
        rt.recordEvaluation('b', { attemptId: b1.id, epoch: b1.epoch, verdict: 'fail', reason: 'retry once' })
        const b2 = rt.claimTask('b', { workerId: 'w2' })
        rt.submitAttempt(b2.id, { epoch: b2.epoch, output: { tests: 'pass' } })
        rt.recordEvaluation('b', { attemptId: b2.id, epoch: b2.epoch, verdict: 'pass', evidence: [{ hash: 'sha256:b' }] })
        const c = rt.claimTask('c', { workerId: 'w3' })
        rt.submitAttempt(c.id, { epoch: c.epoch, output: { docs: 'done' } })
        rt.recordEvaluation('c', { attemptId: c.id, epoch: c.epoch, verdict: 'pass', evidence: [{ hash: 'sha256:c' }] })
        const state = rt.getState('m1')
        const pass = state.mission.status === 'completed' && state.tasks.every((t) => t.status === 'done') && state.evaluations.length === 4 && b1.epoch === 1 && b2.epoch === 2 && state.attempts.find((x) => x.id === b1.id).status === 'failed' && state.attempts.find((x) => x.id === b2.id).status === 'settled'
        return { pass, baseline: 'no durable retry/attempt fencing state', cairnline: `mission=${state.mission.status}; tasks=${state.tasks.map((t) => t.status).join(',')}; attempts=${state.attempts.length}; attemptsB epochs 1->2; evaluations=${state.evaluations.length}` }
      },
    },
    {
      id: 'mission-cas-and-evidence',
      title: 'Mission CAS rejects stale revisions; pass evaluation without evidence is rejected without state change',
      async run() {
        const rt = planned()
        let casRejected = false
        try { rt.pauseMission('m1', { expectedRevision: rt.getMission('m1').revision - 1 }) } catch (e) { casRejected = e.code === 'REVISION_MISMATCH' }
        const a = rt.claimTask('a', { workerId: 'w' })
        rt.submitAttempt(a.id, { epoch: a.epoch })
        const before = rt.getMission('m1').revision
        let evidenceRejected = false
        try { rt.recordEvaluation('a', { attemptId: a.id, epoch: a.epoch, verdict: 'pass', evidence: [] }) } catch (e) { evidenceRejected = e.code === 'EVIDENCE_REQUIRED' }
        const pass = casRejected && evidenceRejected && rt.getMission('m1').revision === before && rt.listTasks('m1')[0].status === 'submitted'
        return { pass, baseline: 'stale writes/pass-without-evidence accepted', cairnline: `CAS rejected=${casRejected}; evidence rejected=${evidenceRejected}; revision unchanged=${rt.getMission('m1').revision === before}` }
      },
    },
    {
      id: 'mission-crash-recovery-fencing',
      title: 'Crash recovery: reload from JSONL, expire orphan lease, fenced old worker, new epoch completes',
      async run() {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cairnline-m2-mission-'))
        try {
          const file = path.join(dir, 'events.jsonl')
          let now = 9_000_000
          const rt = new MissionRuntime({ file, clock: () => now, leaseTtlMs: 1000 })
          rt.createMission({ id: 'm1', goal: 'recover' })
          rt.acceptPlan('m1', { tasks: [{ id: 'a', goal: 'work', maxAttempts: 2 }] })
          rt.armMission('m1', { expectedRevision: rt.getMission('m1').revision })
          rt.startMission('m1', { expectedRevision: rt.getMission('m1').revision })
          const old = rt.claimTask('a', { workerId: 'old' })
          const restarted = new MissionRuntime({ file, clock: () => now })
          const restoredActive = restarted.getAttempt(old.id).status === 'active' && restarted.listTasks('m1')[0].status === 'running'
          now += 1001
          const recovery = restarted.recoverOrphans({ now })
          let oldFenced = false
          try { restarted.submitAttempt(old.id, { epoch: old.epoch }) } catch (e) { oldFenced = e.code === 'FENCED' || e.code === 'ATTEMPT_NOT_ACTIVE' }
          const fresh = restarted.claimTask('a', { workerId: 'new' })
          restarted.submitAttempt(fresh.id, { epoch: fresh.epoch, output: { recovered: true } })
          restarted.recordEvaluation('a', { attemptId: fresh.id, epoch: fresh.epoch, verdict: 'pass', evidence: [{ hash: 'sha256:recovered' }] })
          const again = new MissionRuntime({ file, clock: () => now })
          const pass = restoredActive && recovery.recovered === 1 && oldFenced && fresh.epoch === 2 && again.getMission('m1').status === 'completed' && again.getAttempt(old.id).status === 'orphaned' && again.getAttempt(fresh.id).status === 'settled'
          return { pass, baseline: 'lost in-memory state on crash; stale worker accepted', cairnline: `restored active=${restoredActive}; recovered=${recovery.recovered}; old fenced=${oldFenced}; new epoch=${fresh.epoch}; reloaded mission=${again.getMission('m1').status}` }
        } finally { fs.rmSync(dir, { recursive: true, force: true }) }
      },
    },
    {
      id: 'mission-budget-envelope',
      title: 'Mission create opens mission total; claim binds worker session under mission envelope',
      async run() {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cairnline-m2-mission-budget-'))
        try {
          const ledger = new BudgetLedger({ defaultLimits: { tokensIn: 1000 } })
          const coordinator = new MissionBudgetCoordinator({ ledger, file: path.join(dir, 'missions.json') })
          const rt = new MissionRuntime({ budgetCoordinator: coordinator })
          rt.createMission({ id: 'm-b', goal: 'accounted' })
          rt.acceptPlan('m-b', { tasks: [{ id: 'a', goal: 'work', maxAttempts: 1 }] })
          rt.armMission('m-b', { expectedRevision: rt.getMission('m-b').revision })
          rt.startMission('m-b', { expectedRevision: rt.getMission('m-b').revision })
          rt.claimTask('a', { workerId: 'w', sessionId: 'worker-s', missionId: 'm-b' })
          const pass = ledger.hasAccount('mission:m-b:total') && ledger.accounts.get('session:worker-s')?.parentId === 'mission:m-b:total' && coordinator.missionIdForSession('worker-s') === 'm-b'
          return { pass, baseline: 'mission tasks not tied to mission budget envelope', cairnline: `mission total exists=${ledger.hasAccount('mission:m-b:total')}; worker session parent=${ledger.accounts.get('session:worker-s')?.parentId}` }
        } finally { fs.rmSync(dir, { recursive: true, force: true }) }
      },
    },
  ],
}
