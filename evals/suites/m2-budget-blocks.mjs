// SPDX-License-Identifier: MIT
// M2 budget exhaustion → mission blocked(reason) fixtures (ADR-0024).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MissionRuntime } from '../../src/mission/runtime.js'
import { apply } from '../../src/index.js'

class FakeCtx {
  constructor(agents = []) { this.agents = agents; this.listeners = new Map(); this.effects = []; this.tools = { registered: [], register: (tool) => { this.tools.registered.push(tool); return () => {} }, getAll: () => this.tools.registered } }
  effect(fn) { const d = fn(); if (typeof d === 'function') this.effects.push(d); return d }
  dispose() { for (const d of this.effects.splice(0).reverse()) { try { d() } catch {} } }
  on(event, fn) { if (!this.listeners.has(event)) this.listeners.set(event, []); this.listeners.get(event).push(fn); return () => {} }
  get(name) { return name === 'agents' ? { list: () => this.agents } : undefined }
  tool(name) { const t = this.tools.registered.find((x) => x.name === name); if (!t) throw new Error(`tool ${name} not registered`); return t }
}
function makeAgent(id) { return { session: { id }, ctx: { tools: { restrict: () => () => {} } } } }
function tmp(prefix) { return fs.mkdtempSync(path.join(os.tmpdir(), `cairnline-m2-budget-block-${prefix}-`)) }
async function setup(dir, mode = 'enforce') {
  const agent = makeAgent('sess-budget-test'); const ctx = new FakeCtx([agent])
  apply(ctx, { dataDir: dir, context: { progressiveTools: false }, policy: { ssrfResolveDns: false }, budget: { mode, roleBudgets: { enabled: true, executionShare: 0.85, evaluationShare: 0.15 }, defaultLimit: { tokensIn: 100000, tokensOut: 100000, toolCalls: 100 }, defaultMaxOutputTokens: 100 } })
  const wf = ctx.tool('cairnline_workflow'); const missionTool = ctx.tool('cairnline_mission')
  const call = (args) => wf.execute(args, { agent }); const revOf = (s) => Number((s.match(/revision=(\d+)/) ?? [])[1])
  const start = async (missionId, limits) => { let r = await call({ action: 'create', missionId, goal: 'budget test', limits }); r = await call({ action: 'plan', missionId, tasks: [{ id: 'a', goal: 'work', maxAttempts: 1 }] }); r = await call({ action: 'arm', missionId, expectedRevision: revOf(r.summary) }); return call({ action: 'start', missionId, expectedRevision: revOf(r.summary) }) }
  return { ctx, agent, wf, missionTool, call, revOf, start }
}
const longMessage = (chars) => [{ role: 'user', content: 'a'.repeat(chars) }]
function cleanup(ctx, dir) { try { ctx.dispose() } catch {} try { fs.rmSync(dir, { recursive: true, force: true }) } catch {} }

export default {
  name: 'm2-budget-blocks',
  version: '0.1.0',
  fixtures: [
    {
      id: 'runtime-block-persist-resume',
      title: 'MissionRuntime blockMissionForBudget persists blocked reason/details, ignores terminal missions, resume clears block',
      async run() {
        const dir = tmp('runtime'); const file = path.join(dir, 'events.jsonl')
        try {
          const rt = new MissionRuntime({ file, clock: () => 1000 })
          rt.createMission({ id: 'm1', goal: 'budget block' }); rt.acceptPlan('m1', { tasks: [{ id: 'a', goal: 'x' }] })
          rt.armMission('m1', { expectedRevision: rt.getMission('m1').revision }); rt.startMission('m1', { expectedRevision: rt.getMission('m1').revision })
          const blocked = rt.blockMissionForBudget('m1', { reason: 'evaluator-budget-exhausted', details: { bucket: 'tokensIn', scopeAccountId: 'mission:m1:evaluation' } })
          const reopened = new MissionRuntime({ file, clock: () => 1000 })
          const persisted = reopened.getMission('m1').status === 'blocked' && reopened.getMission('m1').blockedReason === 'evaluator-budget-exhausted' && reopened.getMission('m1').blockedDetails?.scopeAccountId === 'mission:m1:evaluation'
          const firstReasonSticks = reopened.blockMissionForBudget('m1', { reason: 'budget-exhausted' }).blockedReason === 'evaluator-budget-exhausted'
          const resumed = reopened.resumeMission('m1', { expectedRevision: reopened.getMission('m1').revision })
          reopened.cancelMission('m1', { expectedRevision: reopened.getMission('m1').revision })
          const pass = blocked.status === 'blocked' && persisted && firstReasonSticks && resumed.status === 'running' && resumed.blockedReason === null && resumed.blockedDetails === null && reopened.blockMissionForBudget('m1', { reason: 'budget-exhausted' }).status === 'cancelled' && reopened.blockMissionForBudget('missing', { reason: 'x' }) === null
          return { pass, baseline: 'budget denial only throws; mission stays running with no blocked reason', cairnline: `blocked=${blocked.status}/${blocked.blockedReason}; persisted=${persisted}; resumed=${resumed.status}; terminalNoop=${reopened.getMission('m1').status === 'cancelled'}` }
        } finally { fs.rmSync(dir, { recursive: true, force: true }) }
      },
    },
    {
      id: 'plugin-evaluator-exhaustion-blocks',
      title: 'enforce mode: evaluation-role LLM reservation denial blocks mission with evaluator-budget-exhausted and still throws CAIRNLINE_BUDGET_EXHAUSTED',
      async run() {
        const dir = tmp('eval'); const h = await setup(dir, 'enforce')
        try {
          await h.start('m-eval', { tokensIn: 1000, tokensOut: 20000 })
          await h.missionTool.execute({ action: 'bind', missionId: 'm-eval', sessionId: 'eval-stream', role: 'evaluation' }, { agent: h.agent })
          const [stream] = h.ctx.listeners.get('llm/stream')
          let threwCode = null
          try { stream({ provider: 'p', model: 'm', sessionId: 'eval-stream', purpose: 'conversation', messages: longMessage(1000) }, () => (async function* () {})()) } catch (e) { threwCode = e.code }
          const status = await h.call({ action: 'status', missionId: 'm-eval' })
          const events = fs.readFileSync(path.join(dir, 'mission', 'events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
          const blockEvent = events.find((e) => e.type === 'mission.blocked')
          const pass = threwCode === 'CAIRNLINE_BUDGET_EXHAUSTED' && /status=blocked blockedReason=evaluator-budget-exhausted/.test(status.summary) && blockEvent?.data.reason === 'evaluator-budget-exhausted' && blockEvent?.data.details?.scopeAccountId === 'mission:m-eval:evaluation' && blockEvent?.data.details?.bucket === 'tokensIn' && blockEvent?.data.details?.sessionId === 'eval-stream'
          return { pass, baseline: 'evaluation overrun only fails the LLM call; mission keeps running', cairnline: `threw=${threwCode}; status=${/status=(\w+)/.exec(status.summary)?.[1]}; blockedReason=${blockEvent?.data.reason}; scope=${blockEvent?.data.details?.scopeAccountId}` }
        } finally { cleanup(h.ctx, dir) }
      },
    },
    {
      id: 'plugin-execution-exhaustion-blocks',
      title: 'enforce mode: execution-role LLM reservation denial blocks mission with budget-exhausted',
      async run() {
        const dir = tmp('exec'); const h = await setup(dir, 'enforce')
        try {
          await h.start('m-exec', { tokensIn: 1000, tokensOut: 20000 })
          await h.missionTool.execute({ action: 'bind', missionId: 'm-exec', sessionId: 'exec-stream', role: 'execution' }, { agent: h.agent })
          const [stream] = h.ctx.listeners.get('llm/stream')
          let threwCode = null
          try { stream({ provider: 'p', model: 'm', sessionId: 'exec-stream', purpose: 'conversation', messages: longMessage(4000) }, () => (async function* () {})()) } catch (e) { threwCode = e.code }
          const status = await h.call({ action: 'status', missionId: 'm-exec' })
          const events = fs.readFileSync(path.join(dir, 'mission', 'events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
          const blockEvent = events.find((e) => e.type === 'mission.blocked')
          const pass = threwCode === 'CAIRNLINE_BUDGET_EXHAUSTED' && /status=blocked blockedReason=budget-exhausted/.test(status.summary) && blockEvent?.data.reason === 'budget-exhausted' && blockEvent?.data.details?.scopeAccountId === 'mission:m-exec:execution'
          return { pass, baseline: 'execution overrun only fails the LLM call; mission keeps running', cairnline: `threw=${threwCode}; status=${/status=(\w+)/.exec(status.summary)?.[1]}; blockedReason=${blockEvent?.data.reason}; scope=${blockEvent?.data.details?.scopeAccountId}` }
        } finally { cleanup(h.ctx, dir) }
      },
    },
    {
      id: 'plugin-advisory-overlimit-no-block',
      title: 'advisory mode: over-limit evaluation stream is recorded and mission stays running (no blocked state)',
      async run() {
        const dir = tmp('advisory'); const h = await setup(dir, 'advisory')
        try {
          await h.start('m-adv', { tokensIn: 1000, tokensOut: 20000 })
          await h.missionTool.execute({ action: 'bind', missionId: 'm-adv', sessionId: 'eval-adv', role: 'evaluation' }, { agent: h.agent })
          const [stream] = h.ctx.listeners.get('llm/stream')
          let chunks = []
          try {
            const iterable = stream({ provider: 'p', model: 'm', sessionId: 'eval-adv', purpose: 'conversation', messages: longMessage(1000) }, () => (async function* () { yield { type: 'usage', usage: { inputTokens: 300, outputTokens: 5 } } })())
            for await (const c of iterable) chunks.push(c.type)
          } catch (e) { chunks = ['THREW:' + e.code] }
          const status = await h.call({ action: 'status', missionId: 'm-adv' })
          const pass = chunks.length === 1 && chunks[0] === 'usage' && /status=running/.test(status.summary) && !/blockedReason=/.test(status.summary)
          return { pass, baseline: 'advisory over-limit call throws or mission blocked', cairnline: `chunks=${chunks.join(',')}; status=${/status=(\w+)/.exec(status.summary)?.[1]}; blockedReasonPresent=${/blockedReason=/.test(status.summary)}` }
        } finally { cleanup(h.ctx, dir) }
      },
    },
  ],
}
