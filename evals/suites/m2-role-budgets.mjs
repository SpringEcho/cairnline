// SPDX-License-Identifier: MIT
// M2 execution/evaluation role budget sub-accounts fixtures (ADR-0023).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { BudgetLedger } from '../../src/budget/ledger.js'
import { MissionBudgetCoordinator } from '../../src/runtime/mission-budget.js'
import { MissionRuntime } from '../../src/mission/runtime.js'
import { apply } from '../../src/index.js'

class FakeCtx {
  constructor(agents) { this.agents = agents; this.listeners = new Map(); this.effects = []; this.tools = { registered: [], register: (tool) => { this.tools.registered.push(tool); return () => {} }, getAll: () => this.tools.registered } }
  effect(fn) { const d = fn(); if (typeof d === 'function') this.effects.push(d); return d }
  dispose() { for (const d of this.effects.splice(0).reverse()) { try { d() } catch {} } }
  on(event, fn) { if (!this.listeners.has(event)) this.listeners.set(event, []); this.listeners.get(event).push(fn); return () => {} }
  get(name) { return name === 'agents' ? { list: () => this.agents } : undefined }
  tool(name) { const t = this.tools.registered.find((x) => x.name === name); if (!t) throw new Error(`tool ${name} not registered`); return t }
}
function makeAgent(id) {
  const filters = []
  return { agent: { session: { id }, ctx: { tools: { restrict: (filter) => { const e = { filter }; filters.push(e); return () => { const i = filters.indexOf(e); if (i >= 0) filters.splice(i, 1) } } } } } }
}

export default {
  name: 'm2-role-budgets',
  version: '0.1.0',
  fixtures: [
    {
      id: 'role-budget-split-protection',
      title: 'roleBudgets splits mission limits 85/15: execution cannot spend evaluation share, evaluation keeps full subsidy',
      async run() {
        const ledger = new BudgetLedger()
        const coordinator = new MissionBudgetCoordinator({ ledger, roleBudgets: true, executionShare: 0.85, evaluationShare: 0.15 })
        coordinator.createMission('m-role', { limits: { tokensIn: 1000, tokensOut: 200 } })
        const exec = ledger.accounts.get('mission:m-role:execution'); const ev = ledger.accounts.get('mission:m-role:evaluation')
        coordinator.bindSession('m-role', 'exec-s', { role: 'execution' }); coordinator.bindSession('m-role', 'eval-s', { role: 'evaluation' })
        const over = ledger.reserve('session:exec-s', { tokensIn: 851 })
        const r1 = ledger.reserve('session:exec-s', { tokensIn: 850 }); if (r1.ok) ledger.settle(r1.reservationId, { tokensIn: 850 })
        const r2 = ledger.reserve('session:eval-s', { tokensIn: 150 }); if (r2.ok) ledger.settle(r2.reservationId, { tokensIn: 150 })
        const mission = ledger.status('mission:m-role:total')
        const pass = exec.limits.tokensIn === 850 && exec.limits.tokensOut === 170 && ev.limits.tokensIn === 150 && ev.limits.tokensOut === 30 && over.ok === false && over.scopeAccountId === 'mission:m-role:execution' && r1.ok && r2.ok && mission.settled.tokensIn === 1000 && ledger.reserve('session:exec-s', { tokensIn: 1 }).ok === false
        return { pass, baseline: 'execution and evaluation share one mission pool; execution can consume evaluation budget', cairnline: `exec cap=${exec.limits.tokensIn} eval cap=${ev.limits.tokensIn}; exec overrun denied at=${over.scopeAccountId}; settled mission=${mission.settled.tokensIn}` }
      },
    },
    {
      id: 'role-budget-optin-persistence',
      title: 'roleBudgets is opt-in; a persisted role-enabled mission still binds by role after coordinator reload',
      async run() {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cairnline-m2-role-persist-'))
        try {
          const ledger = new BudgetLedger()
          const plain = new MissionBudgetCoordinator({ ledger, file: path.join(dir, 'plain.json') })
          plain.createMission('m-plain', { limits: { tokensIn: 1000 } })
          const plainParent = plain.bindSession('m-plain', 's-plain', { role: 'evaluation' }).parentId
          const file = path.join(dir, 'roles.json')
          const first = new MissionBudgetCoordinator({ ledger, file, roleBudgets: true })
          first.createMission('m-persist', { limits: { tokensIn: 100 } })
          const reloaded = new MissionBudgetCoordinator({ ledger, file })
          const evalParent = reloaded.bindSession('m-persist', 's-eval', { role: 'evaluation' }).parentId
          const pass = !ledger.hasAccount('mission:m-plain:evaluation') && plainParent === 'mission:m-plain:total' && reloaded.missions.get('m-persist').roleBudgets === true && evalParent === 'mission:m-persist:evaluation' && ledger.accounts.get('session:s-eval').parentId === 'mission:m-persist:evaluation' && reloaded.roleForSession('s-eval') === 'evaluation'
          return { pass, baseline: 'role boundaries lost on reload or enabled globally by accident', cairnline: `plainParent=${plainParent}; reloadedRoleBudget=${reloaded.missions.get('m-persist').roleBudgets}; evalParent=${evalParent}` }
        } finally { fs.rmSync(dir, { recursive: true, force: true }) }
      },
    },
    {
      id: 'runtime-worker-evaluator-role-binding',
      title: 'MissionRuntime binds claim worker session under execution role and recordEvaluation evaluator session under evaluation role',
      async run() {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cairnline-m2-role-runtime-'))
        try {
          const ledger = new BudgetLedger()
          const coordinator = new MissionBudgetCoordinator({ ledger, file: path.join(dir, 'missions.json'), roleBudgets: true })
          const rt = new MissionRuntime({ budgetCoordinator: coordinator, clock: () => 1_000_000 })
          rt.createMission({ id: 'm-run', goal: 'role budgets', limits: { tokensIn: 1000, tokensOut: 200 } })
          rt.acceptPlan('m-run', { tasks: [{ id: 'a', goal: 'work', maxAttempts: 1 }] })
          rt.armMission('m-run', { expectedRevision: rt.getMission('m-run').revision }); rt.startMission('m-run', { expectedRevision: rt.getMission('m-run').revision })
          const attempt = rt.claimTask('a', { workerId: 'w', sessionId: 'worker-role-session', missionId: 'm-run' })
          const workerParent = ledger.accounts.get('session:worker-role-session').parentId
          rt.submitAttempt(attempt.id, { epoch: attempt.epoch, output: { ok: true } })
          rt.recordEvaluation('a', { attemptId: attempt.id, epoch: attempt.epoch, verdict: 'pass', evidence: [{ hash: 'sha256:role' }], evaluatorSessionId: 'eval-direct-session' })
          const evalParent = ledger.accounts.get('session:eval-direct-session').parentId
          const m = ledger.status('mission:m-run:total')
          const pass = workerParent === 'mission:m-run:execution' && evalParent === 'mission:m-run:evaluation' && coordinator.roleForSession('eval-direct-session') === 'evaluation' && rt.getMission('m-run').status === 'completed' && m.childAccountIds.includes('mission:m-run:execution') && m.childAccountIds.includes('mission:m-run:evaluation')
          return { pass, baseline: 'worker/evaluator sessions both attach flat to mission total', cairnline: `workerParent=${workerParent}; evaluatorParent=${evalParent}; mission=${rt.getMission('m-run').status}` }
        } finally { fs.rmSync(dir, { recursive: true, force: true }) }
      },
    },
    {
      id: 'plugin-workflow-role-budgets',
      title: 'Plugin config roleBudgets enabled: workflow create with limits opens role sub-accounts and claim binds session under execution role',
      async run() {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cairnline-m2-role-plugin-'))
        const ctx = new FakeCtx([makeAgent('sess-role').agent]); const agent = ctx.agents[0]
        try {
          apply(ctx, { dataDir: dir, context: { progressiveTools: false }, policy: { ssrfResolveDns: false }, budget: { roleBudgets: { enabled: true, executionShare: 0.85, evaluationShare: 0.15 }, defaultLimit: { tokensIn: 100000, tokensOut: 1000 } } })
          const wf = ctx.tool('cairnline_workflow')
          const call = (args) => wf.execute(args, { agent })
          const revOf = (s) => Number((s.match(/revision=(\d+)/) ?? [])[1])
          let r = await call({ action: 'create', missionId: 'm-role-wf', goal: 'role budget', limits: { tokensIn: 1000, tokensOut: 200 } })
          r = await call({ action: 'plan', missionId: 'm-role-wf', tasks: [{ id: 'a', goal: 'work', maxAttempts: 1 }] })
          r = await call({ action: 'arm', missionId: 'm-role-wf', expectedRevision: revOf(r.summary) })
          r = await call({ action: 'start', missionId: 'm-role-wf', expectedRevision: revOf(r.summary) })
          r = await call({ action: 'claim', missionId: 'm-role-wf', taskId: 'a' })
          const events = fs.readFileSync(path.join(dir, 'ledger', 'events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
          const opened = events.filter((e) => e.type === 'account.opened').map((e) => e.data)
          const exec = opened.find((a) => a.accountId === 'mission:m-role-wf:execution')
          const ev = opened.find((a) => a.accountId === 'mission:m-role-wf:evaluation')
          const sess = opened.find((a) => a.accountId === 'session:sess-role')
          const pass = exec?.limits.tokensIn === 850 && exec?.limits.tokensOut === 170 && exec?.parentId === 'mission:m-role-wf:total' && ev?.limits.tokensIn === 150 && ev?.limits.tokensOut === 30 && ev?.parentId === 'mission:m-role-wf:total' && sess?.parentId === 'mission:m-role-wf:execution'
          return { pass, baseline: 'plugin cannot split mission budget into execution/evaluation child accounts', cairnline: `execLimit=${exec?.limits.tokensIn}/${exec?.limits.tokensOut}; evalLimit=${ev?.limits.tokensIn}/${ev?.limits.tokensOut}; sessionParent=${sess?.parentId}` }
        } finally { try { ctx.dispose() } catch {} try { fs.rmSync(dir, { recursive: true, force: true }) } catch {} }
      },
    },
  ],
}
