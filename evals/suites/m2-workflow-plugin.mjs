// SPDX-License-Identifier: MIT
// M2 plugin-level workflow tool + tools/execute automatic effect fixtures (ADR-0022).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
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
  const agent = { session: { id }, ctx: { tools: { restrict: (filter) => { const e = { filter }; filters.push(e); return () => { const i = filters.indexOf(e); if (i >= 0) filters.splice(i, 1) } } } } }
  return { agent, filters }
}
async function setup(prefix, agentId = 'sess-wf') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `cairnline-m2-wf-${prefix}-`))
  const { agent } = makeAgent(agentId)
  const ctx = new FakeCtx([agent])
  apply(ctx, { dataDir: dir, context: { progressiveTools: false }, budget: { defaultLimit: { tokensIn: 100_000, tokensOut: 1000, toolCalls: 100 }, defaultMaxOutputTokens: 100 }, policy: { ssrfResolveDns: false } })
  const wf = ctx.tool('cairnline_workflow')
  const call = (args) => wf.execute(args, { agent })
  const revOf = (summary) => Number((summary.match(/revision=(\d+)/) ?? [])[1])
  const startMission = async (missionId = 'm-wf', taskId = 'a') => {
    await call({ action: 'create', missionId, goal: 'deliver' })
    let r = await call({ action: 'plan', missionId, tasks: [{ id: taskId, goal: 'do work', maxAttempts: 2 }] })
    r = await call({ action: 'arm', missionId, expectedRevision: revOf(r.summary) })
    r = await call({ action: 'start', missionId, expectedRevision: revOf(r.summary) })
    return r
  }
  return { dir, ctx, agent, wf, call, revOf, startMission, cleanup: () => { try { ctx.dispose() } catch {} try { fs.rmSync(dir, { recursive: true, force: true }) } catch {} } }
}

export default {
  name: 'm2-workflow-plugin',
  version: '0.1.0',
  fixtures: [
    {
      id: 'plugin-workflow-lifecycle-budget',
      title: 'cairnline_workflow tool drives create/plan/arm/start/claim/submit/evaluate/status and binds session under mission budget envelope',
      async run() {
        const h = await setup('lifecycle')
        try {
          await h.startMission('m-wf', 'a')
          let r = await h.call({ action: 'claim', missionId: 'm-wf', taskId: 'a' })
          const m = r.summary.match(/attempt=(\S+) epoch=(\d+) session=(\S+)/)
          const budget = (await h.ctx.tool('cairnline_budget').execute({}, { agent: h.agent })).summary
          const boundToMission = /missionAccount=mission:m-wf:total/.test(budget) && m?.[3] === 'sess-wf'
          r = await h.call({ action: 'submit', missionId: 'm-wf', attemptId: m[1], epoch: Number(m[2]), output: { done: true } })
          const submitted = /submitted attempt=/.test(r.summary)
          r = await h.call({ action: 'evaluate', missionId: 'm-wf', taskId: 'a', attemptId: m[1], epoch: Number(m[2]), verdict: 'pass', evidence: [{ hash: 'sha256:wf' }] })
          const passed = /verdict=pass/.test(r.summary)
          r = await h.call({ action: 'status', missionId: 'm-wf' })
          const pass = Boolean(m) && boundToMission && submitted && passed && /status=completed/.test(r.summary)
          return { pass, baseline: 'workflow state is library-only, not controllable from plugin tools', cairnline: `claimed=${m?.[1]}; sessionBoundToMission=${boundToMission}; submitted=${submitted}; evaluated=${passed}; final=${/status=(\w+)/.exec(r.summary)?.[1]}` }
        } finally { h.cleanup() }
      },
    },
    {
      id: 'plugin-tools-execute-auto-effect',
      title: 'tools/execute listener records intent/commit effects for a session claimed to an active attempt and refuses committed replay before next()',
      async run() {
        const h = await setup('effects')
        try {
          await h.startMission('m-wf', 'a')
          let r = await h.call({ action: 'claim', missionId: 'm-wf', taskId: 'a' })
          const m = r.summary.match(/attempt=(\S+) epoch=(\d+) session=(\S+)/)
          const listeners = h.ctx.listeners.get('tools/execute') ?? []
          const toolExec = { name: 'pwsh', arguments: { command: 'echo hi' }, callId: 'call-wf-1', agent: h.agent }
          let nextCalls = 0
          const result = await listeners[0](toolExec, async () => { nextCalls++; return { isError: false, value: { output: 'hi' }, content: [] } })
          const events = fs.readFileSync(path.join(h.dir, 'mission', 'events.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line))
          const intents = events.filter((e) => e.type === 'effect.intent'); const commits = events.filter((e) => e.type === 'effect.committed')
          let replayCode = null
          try { await listeners[0](toolExec, async () => { nextCalls++; return { isError: false, value: {} } }) } catch (e) { replayCode = e.code }
          const pass = listeners.length === 1 && nextCalls === 1 && result.isError === false && intents.length === 1 && commits.length === 1 && intents[0].data.missionId === 'm-wf' && intents[0].data.attemptId === m?.[1] && intents[0].data.tool === 'pwsh' && intents[0].data.sideEffect === 'non-idempotent' && /^sha256:[a-f0-9]{64}$/.test(commits[0].data.resultDigest) && replayCode === 'EFFECT_REPLAYED' && nextCalls === 1
          return { pass, baseline: 'DSH tool calls not tied to mission effects', cairnline: `listeners=${listeners.length}; nextCalls=${nextCalls}; effects=${intents.length}/${commits.length}; tool=${intents[0]?.data.tool}; replay=${replayCode}` }
        } finally { h.cleanup() }
      },
    },
    {
      id: 'plugin-tools-execute-passthrough-readonly',
      title: 'tools/execute passes through non-mission sessions and read-only tools without recording effects',
      async run() {
        const h = await setup('passthrough')
        try {
          await h.startMission('m-wf', 'a')
          await h.call({ action: 'claim', missionId: 'm-wf', taskId: 'a' })
          const listener = h.ctx.listeners.get('tools/execute')[0]
          let calls = 0
          const next = async () => { calls++; return { isError: false, value: {}, content: [] } }
          await listener({ name: 'pwsh', arguments: { command: 'x' }, callId: 'c-other', agent: { session: { id: 'other-session' } } }, next)
          await listener({ name: 'read', arguments: { file_path: 'a.txt' }, callId: 'c-read', agent: h.agent }, next)
          const events = fs.readFileSync(path.join(h.dir, 'mission', 'events.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line))
          const effects = events.filter((e) => e.type.startsWith('effect.'))
          const budgetEvents = events.filter((e) => e.type.startsWith('budget.'))
          const pass = calls === 2 && effects.length === 0 && budgetEvents.length === 0
          return { pass, baseline: 'interceptor records unrelated/read-only calls or charges budget', cairnline: `nextCalls=${calls}; effectEvents=${effects.length}; budgetEventsInMissionLog=${budgetEvents.length}` }
        } finally { h.cleanup() }
      },
    },
    {
      id: 'plugin-workflow-orphan-recovery-and-cancel',
      title: 'workflow claim with tiny lease + recover orphans via tool; cancel prevents further tools/execute interception',
      async run() {
        const h = await setup('recover-cancel')
        try {
          await h.startMission('m-r', 'a')
          let r = await h.call({ action: 'claim', missionId: 'm-r', taskId: 'a', ttlMs: 1 })
          await new Promise((resolve) => setTimeout(resolve, 15))
          r = await h.call({ action: 'recover', missionId: 'm-r' })
          const recovered = /recovered=1/.test(r.summary)
          r = await h.call({ action: 'status', missionId: 'm-r' })
          const readyAfterRecover = /tasks=a:ready@1/.test(r.summary) && /status=running/.test(r.summary)
          r = await h.call({ action: 'claim', missionId: 'm-r', taskId: 'a' })
          const claim2 = r.summary.match(/attempt=(\S+) epoch=(\d+)/)
          r = await h.call({ action: 'status', missionId: 'm-r' })
          await h.call({ action: 'cancel', missionId: 'm-r', expectedRevision: h.revOf(r.summary), reason: 'test cancel' })
          const listener = h.ctx.listeners.get('tools/execute')[0]
          let calls = 0
          const result = await listener({ name: 'pwsh', arguments: { command: 'x' }, callId: 'c-after-cancel', agent: h.agent }, async () => { calls++; return { isError: false, value: { ok: true }, content: [] } })
          r = await h.call({ action: 'status', missionId: 'm-r' })
          const pass = recovered && readyAfterRecover && claim2?.[2] === '2' && /status=cancelled/.test(r.summary) && calls === 1 && result.isError === false
          return { pass, baseline: 'orphan attempt not recoverable; cancelled mission still intercepts tools', cairnline: `recovered=${recovered}; readyAfterRecover=${readyAfterRecover}; secondClaimEpoch=${claim2?.[2]}; final=${/status=(\w+)/.exec(r.summary)?.[1]}; passthroughAfterCancel=${calls === 1}` }
        } finally { h.cleanup() }
      },
    },
  ],
}
