// SPDX-License-Identifier: MIT
// M2 MissionSupervisor fixtures (ADR-0025).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { BudgetLedger } from '../../src/budget/ledger.js'
import { MissionBudgetCoordinator } from '../../src/runtime/mission-budget.js'
import { MissionRuntime } from '../../src/mission/runtime.js'
import { MissionSupervisor } from '../../src/mission/supervisor.js'
import { FunctionWorkerAdapter, FunctionEvaluator } from '../../src/mission/driver.js'

function runningMission(rt, id = 'm1', task = true) {
  rt.createMission({ id, goal: 'supervised' })
  rt.acceptPlan(id, { tasks: task ? [{ id: 'a', goal: 'work', maxAttempts: 2 }] : [] })
  rt.armMission(id, { expectedRevision: rt.getMission(id).revision })
  rt.startMission(id, { expectedRevision: rt.getMission(id).revision })
}

export default {
  name: 'm2-supervisor',
  version: '0.1.0',
  fixtures: [
    {
      id: 'supervisor-budget-auto-resume',
      title: 'Supervisor auto-resumes budget-blocked mission only after failing bucket gains headroom; timer start/stop idempotent',
      async run() {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cairnline-m2-sup-budget-'))
        try {
          const ledger = new BudgetLedger()
          const coordinator = new MissionBudgetCoordinator({ ledger, file: path.join(dir, 'missions.json'), roleBudgets: true })
          const rt = new MissionRuntime({ budgetCoordinator: coordinator, clock: () => 1000 })
          rt.createMission({ id: 'm1', goal: 'supervised', limits: { tokensIn: 1000, tokensOut: 20000 } })
          rt.acceptPlan('m1', { tasks: [{ id: 'a', goal: 'work', maxAttempts: 2 }] })
          rt.armMission('m1', { expectedRevision: rt.getMission('m1').revision }); rt.startMission('m1', { expectedRevision: rt.getMission('m1').revision })
          coordinator.bindSession('m1', 'eval-s', { role: 'evaluation' })
          const reserved = ledger.reserve('session:eval-s', { tokensIn: 150 }); ledger.settle(reserved.reservationId, { tokensIn: 150 })
          rt.blockMissionForBudget('m1', { reason: 'evaluator-budget-exhausted', details: { bucket: 'tokensIn', scopeAccountId: 'mission:m1:evaluation' } })
          const supervisor = new MissionSupervisor({ runtime: rt, clock: () => 2000 })
          const before = await supervisor.tick({ now: 2000 })
          const stayedBlocked = before.resumed.length === 0 && rt.getMission('m1').status === 'blocked'
          ledger.setLimits('mission:m1:evaluation', { tokensIn: 300, tokensOut: 3000 })
          const after = await supervisor.tick({ now: 3000 })
          const resumed = after.resumed.length === 1 && after.resumed[0] === 'm1' && rt.getMission('m1').status === 'running' && rt.getMission('m1').blockedReason === null
          const timerOk = supervisor.start({ intervalMs: 1000 }) === true && supervisor.start({ intervalMs: 1000 }) === false && supervisor.stop() === true && supervisor.stop() === false
          const pass = stayedBlocked && resumed && timerOk
          return { pass, baseline: 'blocked mission never resumes after limit increase', cairnline: `beforeRaiseStatus=${before.resumed.length === 0 ? 'blocked' : 'resumed'}; afterRaiseResumed=${after.resumed.join(',') || '(none)'}; final=${rt.getMission('m1').status}; timer=${timerOk}` }
        } finally { fs.rmSync(dir, { recursive: true, force: true }) }
      },
    },
    {
      id: 'supervisor-nonbudget-blocks-untouched',
      title: 'Supervisor never auto-resumes non-budget blocked, malformed budget-blocked, or terminal missions',
      async run() {
        const rt = new MissionRuntime({ clock: () => 1000 })
        runningMission(rt, 'm-human'); rt.blockMission('m-human', { reason: 'needs-human', expectedRevision: rt.getMission('m-human').revision })
        runningMission(rt, 'm-malformed'); rt.blockMissionForBudget('m-malformed', { reason: 'evaluator-budget-exhausted', details: null })
        runningMission(rt, 'm-cancelled'); rt.cancelMission('m-cancelled', { expectedRevision: rt.getMission('m-cancelled').revision })
        const supervisor = new MissionSupervisor({ runtime: rt, ledger: new BudgetLedger() })
        const tick = await supervisor.tick({ now: 2000 })
        const pass = tick.resumed.length === 0 && rt.getMission('m-human').status === 'blocked' && rt.getMission('m-human').blockedReason === 'needs-human' && rt.getMission('m-malformed').status === 'blocked' && rt.getMission('m-cancelled').status === 'cancelled' && supervisor.budgetRecovered(rt.getMission('m-malformed')) === false && supervisor.budgetRecovered(rt.getMission('m-human')) === false
        return { pass, baseline: 'supervisor blindly resumes every blocked mission', cairnline: `resumed=${tick.resumed.length}; human=${rt.getMission('m-human').status}/${rt.getMission('m-human').blockedReason}; malformed=${rt.getMission('m-malformed').status}; terminal=${rt.getMission('m-cancelled').status}` }
      },
    },
    {
      id: 'supervisor-orphan-recovery-and-drive',
      title: 'Tick recovers orphaned lease then drives task to completion with new epoch attempt',
      async run() {
        let now = 1_000_000
        const rt = new MissionRuntime({ clock: () => now, leaseTtlMs: 500 })
        runningMission(rt, 'm1')
        const old = rt.claimTask('a', { workerId: 'old-worker', sessionId: 'old-session' })
        now += 600
        const worker = new FunctionWorkerAdapter({ id: 'w', run: async ({ task, attempt }) => ({ output: { task: task.id, epoch: attempt.epoch, ok: true } }) })
        const evaluator = new FunctionEvaluator({ id: 'ev', evaluate: async ({ attempt }) => ({ verdict: 'pass', evidence: [{ hash: `sha256:${attempt.id}` }] }) })
        const supervisor = new MissionSupervisor({ runtime: rt, clock: () => now })
        const tick = await supervisor.tick({ worker, evaluator, now })
        const state = rt.getState('m1')
        const pass = tick.recovered === 1 && tick.recoveredAttemptIds[0] === old.id && tick.driven.length === 1 && tick.driven[0].status === 'completed' && tick.errors.length === 0 && state.mission.status === 'completed' && state.attempts[0].status === 'orphaned' && state.attempts[1].status === 'settled' && state.attempts[1].epoch === 2 && state.tasks[0].status === 'done' && state.tasks[0].attemptCount === 2
        return { pass, baseline: 'orphan lease stays active forever; no scheduler drives ready task', cairnline: `recovered=${tick.recovered}; driven=${tick.driven[0]?.status}/${tick.driven[0]?.steps}; attempts=${state.attempts.map((a) => a.status).join('->')}; taskAttemptCount=${state.tasks[0].attemptCount}` }
      },
    },
    {
      id: 'supervisor-multi-mission-isolation',
      title: 'Tick drives multiple running missions; a permanent worker failure in one does not stop the other completing',
      async run() {
        const rt = new MissionRuntime({ clock: () => 1_000_000 })
        runningMission(rt, 'm-fail'); runningMission(rt, 'm-ok')
        const worker = new FunctionWorkerAdapter({ id: 'w', run: async ({ missionId }) => { if (missionId === 'm-fail') { const e = new Error('permanent failure'); e.classification = 'permanent'; throw e } return { output: { ok: true } } } })
        const evaluator = new FunctionEvaluator({ id: 'ev', evaluate: async () => ({ verdict: 'pass', evidence: [{ hash: 'sha256:x' }] }) })
        const supervisor = new MissionSupervisor({ runtime: rt })
        const tick = await supervisor.tick({ worker, evaluator })
        const fail = tick.driven.find((d) => d.missionId === 'm-fail'); const ok = tick.driven.find((d) => d.missionId === 'm-ok')
        const pass = tick.driven.length === 2 && fail?.status === 'failed' && ok?.status === 'completed' && tick.errors.length === 0 && rt.getMission('m-fail').status === 'failed' && rt.getMission('m-ok').status === 'completed'
        return { pass, baseline: 'one failing mission aborts scheduler tick for all missions', cairnline: `driven=${tick.driven.map((d) => `${d.missionId}:${d.status}:${d.steps}`).join(', ')}; errors=${tick.errors.length}` }
      },
    },
  ],
}
