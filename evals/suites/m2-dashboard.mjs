// SPDX-License-Identifier: MIT
// M2 basic read-only mission dashboard fixtures (ADR-0030).
import { MissionRuntime } from '../../src/mission/runtime.js'
import { BudgetLedger } from '../../src/budget/ledger.js'
import { MissionBudgetCoordinator } from '../../src/runtime/mission-budget.js'
import { buildDashboardState, renderDashboardHtml, createDashboardServer } from '../../src/ui/dashboard.js'

function makeCompletedMission(goal = 'dashboard goal') {
  const rt = new MissionRuntime({ clock: () => 1000 })
  rt.createMission({ id: 'm1', goal }); rt.acceptPlan('m1', { tasks: [{ id: 'a', goal: 'work', maxAttempts: 1 }] })
  rt.armMission('m1', { expectedRevision: rt.getMission('m1').revision }); rt.startMission('m1', { expectedRevision: rt.getMission('m1').revision })
  const attempt = rt.claimTask('a', { workerId: 'w', sessionId: 's' }); rt.submitAttempt(attempt.id, { epoch: attempt.epoch, output: { ok: true } })
  rt.recordEvaluation('a', { attemptId: attempt.id, epoch: attempt.epoch, verdict: 'pass', evidence: [{ hash: 'sha256:feed' }] })
  return rt
}

export default {
  name: 'm2-dashboard',
  version: '0.1.0',
  fixtures: [
    {
      id: 'dashboard-state-projection',
      title: 'buildDashboardState projects missions/tasks/attempts/evaluations and budget account usage',
      async run() {
        const rt = makeCompletedMission('ship it'); const ledger = new BudgetLedger(); ledger.openAccount('mission:m1:total', { limits: { tokensIn: 1000, tokensOut: 500 } })
        const state = buildDashboardState({ runtime: rt, ledger, now: 4242 })
        const pass = state.generatedAt === 4242 && JSON.stringify(state.counts) === JSON.stringify({ missions: 1, running: 0, blocked: 0, completed: 1, failed: 0 }) && state.missions[0].goal === 'ship it' && state.missions[0].tasks[0].status === 'done' && state.missions[0].attempts[0].status === 'settled' && state.missions[0].evaluations[0].verdict === 'pass' && state.accounts.length === 1 && state.accounts[0].limits.tokensIn === 1000
        return { pass, baseline: 'no UI/state projection; operators must read raw JSONL/events', cairnline: `missions=${state.missions.length}; counts=${JSON.stringify(state.counts)}; accounts=${state.accounts.length}` }
      },
    },
    {
      id: 'dashboard-role-bindings',
      title: 'Dashboard state includes session role bindings from the mission budget coordinator',
      async run() {
        const rt = new MissionRuntime({ clock: () => 1000 }); rt.createMission({ id: 'm1', goal: 'roles' })
        const ledger = new BudgetLedger(); const coordinator = new MissionBudgetCoordinator({ ledger, roleBudgets: true })
        coordinator.createMission('m1', { limits: { tokensIn: 1000, tokensOut: 200 } }); coordinator.bindSession('m1', 'eval-s', { role: 'evaluation' }); coordinator.bindSession('m1', 'exec-s', { role: 'execution' })
        const state = buildDashboardState({ runtime: rt, ledger, coordinator, now: 1 })
        const bindings = state.roleBindings.map((b) => `${b.missionId}:${b.sessionId}:${b.role}`).sort()
        const pass = JSON.stringify(bindings) === JSON.stringify(['m1:eval-s:evaluation', 'm1:exec-s:execution']) && state.accounts.some((a) => a.id === 'mission:m1:evaluation') && state.accounts.some((a) => a.id === 'mission:m1:execution')
        return { pass, baseline: 'role bindings only visible inside missions.json/ledger', cairnline: `bindings=${bindings.join(', ')}; accounts=${state.accounts.length}` }
      },
    },
    {
      id: 'dashboard-html-escaping',
      title: 'Rendered HTML escapes mission goals/ids and contains no executable script tags or external assets',
      async run() {
        const rt = new MissionRuntime({ clock: () => 1000 }); rt.createMission({ id: 'm<x>', goal: '<script>alert("x")</script> & "quoted"' })
        const ledger = new BudgetLedger(); ledger.openAccount('mission:m<x>:total', { limits: { tokensIn: 10, tokensOut: 20 } })
        const state = buildDashboardState({ runtime: rt, ledger, now: 2000 }); const html = renderDashboardHtml(state)
        const escaped = html.includes('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &quot;quoted&quot;') && !html.includes('<script>alert') && html.includes('mission:m&lt;x&gt;:total')
        const clean = html.includes('Cairnline Mission Dashboard') && html.includes('auto-refresh 5s') && html.includes('/api/state') && !/<script[\s>]/i.test(html.replace('&lt;script&gt;', ''))
        const pass = escaped && clean
        return { pass, baseline: 'template injection or external script dependency in dashboard HTML', cairnline: `escaped=${escaped}; noScriptTags=${clean}; htmlBytes=${html.length}` }
      },
    },
    {
      id: 'dashboard-http-readonly',
      title: 'Dashboard server serves HTML/JSON on localhost, rejects POST/unknown paths, and handles empty state',
      async run() {
        const rt = makeCompletedMission('http goal'); const ledger = new BudgetLedger(); ledger.openAccount('mission:m1:total', { limits: { tokensIn: 1000 } })
        const dashboard = await createDashboardServer({ runtime: rt, ledger, port: 0, now: () => 9000 }); let empty = null
        try {
          const json = await fetch(`${dashboard.url}/api/state`); const body = await json.json()
          const html = await fetch(`${dashboard.url}/`); const text = await html.text()
          const missing = await fetch(`${dashboard.url}/nope`)
          const post = await fetch(`${dashboard.url}/api/state`, { method: 'POST', body: '{}' })
          empty = await createDashboardServer({ runtime: new MissionRuntime({ clock: () => 1000 }), port: 0 }); const emptyState = await (await fetch(`${empty.url}/api/state`)).json()
          const pass = json.status === 200 && /application\/json/.test(json.headers.get('content-type')) && body.generatedAt === 9000 && body.missions[0].status === 'completed' && html.status === 200 && /text\/html/.test(html.headers.get('content-type')) && text.includes('http goal') && text.includes('mission:m1:total') && missing.status === 404 && post.status === 405 && /GET/.test(post.headers.get('allow') ?? '') && emptyState.missions.length === 0 && emptyState.accounts.length === 0
          return { pass, baseline: 'no live read-only view of missions/budget/evidence', cairnline: `api=${json.status}; html=${html.status}; unknown=${missing.status}; POST=${post.status}; emptyMissions=${emptyState.missions.length}` }
        } finally { if (empty) await empty.close(); await dashboard.close() }
      },
    },
  ],
}
