// SPDX-License-Identifier: MIT
// Plugin integration tests with a fake Cordis-like host: verifies the wiring
// (event listeners, tool registration, restrictions) without touching a live profile.

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { apply } from '../src/index.js'
import { normalizeConfig } from '../src/config.js'

function tmp(_t, prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `cairnline-plugin-${prefix}-`))
}

function cleanup(ctx, dir) {
  ctx.dispose()
  fs.rmSync(dir, { recursive: true, force: true })
}

class FakeCtx {
  constructor(agents = []) {
    this.listeners = new Map()
    this.effects = []
    this.agents = agents
    this.tools = {
      registered: [],
      register: (tool) => { this.tools.registered.push(tool); return () => {} },
      getAll: () => this.tools.registered,
    }
  }
  effect(fn) {
    const disposer = fn()
    if (typeof disposer === 'function') this.effects.push(disposer)
    return disposer
  }
  dispose() {
    for (const disposer of this.effects.splice(0).reverse()) {
      try { disposer() } catch { /* best effort in fake host */ }
    }
  }
  on(event, fn) {
    if (!this.listeners.has(event)) this.listeners.set(event, [])
    this.listeners.get(event).push(fn)
    return () => {}
  }
  get(name) {
    if (name === 'agents') return { list: () => this.agents }
    return undefined
  }
  emit(event, ...args) {
    return Promise.all((this.listeners.get(event) ?? []).map((fn) => fn(...args)))
  }
  tool(name) {
    const found = this.tools.registered.find((t) => t.name === name)
    assert.ok(found, `tool ${name} should be registered`)
    return found
  }
}

function makeAgent(id) {
  const filters = []
  const agent = {
    session: { id },
    ctx: { tools: { restrict: (filter) => { const entry = { filter }; filters.push(entry); return () => { const i = filters.indexOf(entry); if (i >= 0) filters.splice(i, 1) } } } },
  }
  return { agent, filters }
}

function baseConfig(dir, extra = {}) {
  return {
    dataDir: dir,
    policy: { ssrfResolveDns: false, ...(extra.policy ?? {}) },
    ...extra,
    ...(extra.policy ? { policy: { ssrfResolveDns: false, ...extra.policy } } : {}),
  }
}

test('plugin registers its tools and progressively restricts tools per agent', async (t) => {
  const dir = tmp(t, 'expose')
  const { agent, filters } = makeAgent('sess-expose')
  const ctx = new FakeCtx([agent])
  t.after(() => cleanup(ctx, dir))
  ctx.tools.register({ name: 'read', description: 'Read a file' })
  ctx.tools.register({ name: 'pwsh', description: 'Run PowerShell' })
  ctx.tools.register({ name: 'godot_deploy', description: 'Deploy a Godot game export' })
  apply(ctx, baseConfig(dir, { context: { progressiveTools: true, coreTools: ['read', 'pwsh'], searchLimit: 5 } }))
  for (const name of ['cairnline_tool_search', 'cairnline_tool_activate', 'cairnline_budget']) ctx.tool(name)
  assert.equal(filters.length, 1)
  // Fail-open deny-list: only known non-core tools are denied. Core tools and
  // Cairnline's own tools are never named, even if the catalog missed them.
  const deny = filters[0].filter.deny
  assert.ok(Array.isArray(deny))
  assert.ok(deny.includes('godot_deploy'))
  assert.ok(!deny.includes('read') && !deny.includes('pwsh'))
  assert.ok(!deny.includes('cairnline_tool_search') && !deny.includes('cairnline_tool_activate') && !deny.includes('cairnline_budget'))
  assert.ok(!deny.some((n) => n === '' || n === undefined))

  const search = ctx.tool('cairnline_tool_search')
  const found = await search.execute({ query: 'deploy a godot game' }, { agent })
  assert.ok(found.results.some((r) => r.name === 'godot_deploy'))
  assert.ok(!found.results.some((r) => r.name === 'read'), 'already active tools are not suggested again')

  const activate = ctx.tool('cairnline_tool_activate')
  const activated = await activate.execute({ names: ['godot_deploy', 'no_such_tool'] }, { agent })
  assert.deepEqual(activated.added, ['godot_deploy'])
  assert.deepEqual(activated.unknown, ['no_such_tool'])
  assert.equal(filters.length, 0, 'the only non-core tool is now active: old restriction disposed and no empty deny-list needed')
  assert.ok(activated.active.includes('godot_deploy'))
  assert.equal(activate.output.render({}, activated)[0].type, 'text')
})

test('plugin charges actual provider usage and settles reservations', async (t) => {
  const dir = tmp(t, 'usage')
  const { agent } = makeAgent('sess-usage')
  const ctx = new FakeCtx([agent])
  t.after(() => cleanup(ctx, dir))
  apply(ctx, baseConfig(dir, {
    context: { progressiveTools: false },
    budget: { defaultLimit: { tokensIn: 10_000, tokensOut: 1000, toolCalls: 100 }, defaultMaxOutputTokens: 100 },
  }))
  const [stream] = ctx.listeners.get('llm/stream')
  const options = { provider: 'p', model: 'm', sessionId: 'sess-usage', messages: [{ role: 'user', content: 'hello' }] }
  const iterable = stream(options, () => (async function* () {
    yield { type: 'text-delta', index: 0, text: 'hi' }
    yield { type: 'usage', usage: { inputTokens: 50, outputTokens: 20, cacheReadTokens: 5 } }
    yield { type: 'finish', reason: 'stop' }
  })())
  const chunks = []
  for await (const chunk of iterable) chunks.push(chunk.type)
  assert.deepEqual(chunks, ['text-delta', 'usage', 'finish'])

  const budget = ctx.tool('cairnline_budget')
  const status = await budget.execute({}, { agent })
  assert.equal(status.account, 'session:sess-usage')
  assert.match(status.summary, /tokensIn settled\/reserved\/remaining: 55\/0\//)
  assert.match(status.summary, /tokensOut settled\/reserved\/remaining: 20\/0\//)
  assert.ok(fs.existsSync(path.join(dir, 'token-calibration.json')), 'usage observation is persisted for adaptive calibration')
})

test('plugin refuses a model stream when the reservation exceeds the hard cap in enforce mode', async (t) => {
  const dir = tmp(t, 'cap')
  const ctx = new FakeCtx([])
  t.after(() => cleanup(ctx, dir))
  apply(ctx, baseConfig(dir, {
    context: { progressiveTools: false },
    budget: { mode: 'enforce', defaultLimit: { tokensIn: 2, tokensOut: 1000 }, defaultMaxOutputTokens: 100 },
  }))
  const [stream] = ctx.listeners.get('llm/stream')
  assert.throws(() => stream({
    provider: 'p', model: 'm', sessionId: 's-cap', messages: [{ role: 'user', content: 'this prompt is definitely longer than two tokens' }],
  }, () => (async function* () {})()), (error) => error.code === 'CAIRNLINE_BUDGET_EXHAUSTED' && /scripts\/budget-admin\.mjs/.test(error.message))
  // Regression: an exhausted token budget must not also deny tool calls, or
  // the agent cannot inspect the ledger / repair its workspace and the session
  // is permanently bricked even after a human raises the limit.
  const [pre] = ctx.listeners.get('tools/pre-execute')
  let nextCalls = 0
  const decision = await pre({ name: 'pwsh', arguments: { command: 'echo ok' }, callId: 'c-recover', agent: { session: { id: 's-cap' } } }, async () => { nextCalls++; return { kind: 'allow' } })
  assert.equal(decision.kind, 'allow')
  assert.equal(nextCalls, 1)
})

test('advisory mode (default) records an over-limit reservation without blocking the stream', async (t) => {
  const dir = tmp(t, 'advisory')
  const ctx = new FakeCtx([])
  t.after(() => cleanup(ctx, dir))
  apply(ctx, baseConfig(dir, {
    context: { progressiveTools: false },
    budget: { defaultLimit: { tokensIn: 2, tokensOut: 1000 }, defaultMaxOutputTokens: 100 },
  }))
  const [stream] = ctx.listeners.get('llm/stream')
  const options = { provider: 'p', model: 'm', sessionId: 's-advisory', messages: [{ role: 'user', content: 'this prompt is longer than two tokens' }] }
  const iterable = stream(options, () => (async function* () {
    yield { type: 'usage', usage: { inputTokens: 50, outputTokens: 10 } }
  })())
  const chunks = []
  for await (const chunk of iterable) chunks.push(chunk.type)
  assert.deepEqual(chunks, ['usage'])
  const log = fs.readFileSync(path.join(dir, 'ledger', 'events.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line))
  assert.equal(log.filter((event) => event.type === 'budget.reserved').length, 1)
  assert.equal(log.filter((event) => event.type === 'budget.settled').length, 1)
  const summary = (await ctx.tool('cairnline_budget').execute({}, { agent: { session: { id: 's-advisory' } } })).summary
  assert.match(summary, /mode=advisory \(limits shown for information only; not enforced\)/)
})

test('tools/pre-execute denies private web_fetch and allows public URLs through next()', async (t) => {
  const dir = tmp(t, 'ssrf')
  const ctx = new FakeCtx([])
  t.after(() => cleanup(ctx, dir))
  apply(ctx, baseConfig(dir, { context: { progressiveTools: false }, policy: { ssrfResolveDns: false } }))
  const [pre] = ctx.listeners.get('tools/pre-execute')
  let nextCalls = 0
  const next = async () => { nextCalls++; return { kind: 'allow' } }
  const denied = await pre({ name: 'web_fetch', arguments: { url: 'http://169.254.169.254/latest/meta-data/' }, callId: 'c1', agent: { session: { id: 's' } } }, next)
  assert.equal(denied.kind, 'deny')
  assert.equal(denied.info.code, 'CAIRNLINE_POLICY_DENIED')
  assert.match(denied.reason, /SSRF guard/)
  assert.equal(nextCalls, 0)
  const allowed = await pre({ name: 'web_fetch', arguments: { url: 'https://example.com/' }, callId: 'c2', agent: { session: { id: 's' } } }, next)
  assert.equal(allowed.kind, 'allow')
  assert.equal(nextCalls, 1)
})

test('approval memory: allowed-once creates an exact-args scoped grant and reuses it', async (t) => {
  const dir = tmp(t, 'approval')
  const ctx = new FakeCtx([])
  t.after(() => cleanup(ctx, dir))
  apply(ctx, baseConfig(dir, {
    context: { progressiveTools: false },
    budget: { enabled: false },
    policy: {
      ssrfResolveDns: false, rememberApprovals: true, grantUses: 1, grantTtlMs: 60_000,
      rules: [{ id: 'rm-ask', tool: 'pwsh', decision: 'ask', reason: 'destructive command', match: { contains: { command: 'rm -rf' } } }],
    },
  }))
  const [pre] = ctx.listeners.get('tools/pre-execute')
  const session = { id: 'sess-approve' }
  const exec = (callId, command) => ({ name: 'pwsh', arguments: { command }, callId, agent: { session } })
  const next = async () => ({ kind: 'allow' })
  const first = await pre(exec('call-1', 'rm -rf tmp/build'), next)
  assert.equal(first.kind, 'ask')
  await ctx.emit('session/event', session, { type: 'approval/asked', data: { id: 'ap-1', toolName: 'pwsh', callId: 'call-1', reason: first.reason } })
  // Not decided yet: a parallel invocation still asks.
  assert.equal((await pre(exec('call-1b', 'rm -rf tmp/build'), next)).kind, 'ask')
  await ctx.emit('session/event', session, { type: 'approval/decided', data: { id: 'ap-1', outcome: 'allowed-once' } })

  const remembered = await pre(exec('call-2', 'rm -rf tmp/build'), next)
  assert.equal(remembered.kind, 'allow')
  // Grant had one use: the next identical call asks again.
  const again = await pre(exec('call-3', 'rm -rf tmp/build'), next)
  assert.equal(again.kind, 'ask')
  await ctx.emit('session/event', session, { type: 'approval/decided', data: { id: 'ap-1', outcome: 'rejected' } })
})

test('plugin does not remember rejected approvals and does not leak grants across sessions', async (t) => {
  const dir = tmp(t, 'approval-reject')
  const ctx = new FakeCtx([])
  t.after(() => cleanup(ctx, dir))
  apply(ctx, baseConfig(dir, {
    context: { progressiveTools: false }, budget: { enabled: false },
    policy: { ssrfResolveDns: false, rememberApprovals: true, rules: [{ id: 'ask-x', tool: 'custom_tool', decision: 'ask', match: { equals: { mode: 'danger' } } }] },
  }))
  const [pre] = ctx.listeners.get('tools/pre-execute')
  const next = async () => ({ kind: 'allow' })
  const args = { mode: 'danger' }
  const s = { id: 'sess-r' }
  assert.equal((await pre({ name: 'custom_tool', arguments: args, callId: 'c1', agent: { session: s } }, next)).kind, 'ask')
  await ctx.emit('session/event', s, { type: 'approval/asked', data: { id: 'a1', toolName: 'custom_tool', callId: 'c1' } })
  await ctx.emit('session/event', s, { type: 'approval/decided', data: { id: 'a1', outcome: 'rejected' } })
  assert.equal((await pre({ name: 'custom_tool', arguments: args, callId: 'c2', agent: { session: s } }, next)).kind, 'ask')
})

test('auxiliary limit defaults to a 20% child sub-limit and explicit overrides merge', () => {
  const derived = normalizeConfig({ budget: { defaultLimit: { tokensIn: 1000, tokensOut: 500, toolCalls: 10 } } })
  assert.equal(derived.budget.mode, 'advisory')
  assert.equal(derived.budget.auxiliaryShare, 0.2)
  assert.equal(derived.budget.auxiliaryLimit.tokensIn, 200)
  assert.equal(derived.budget.auxiliaryLimit.tokensOut, 100)
  assert.equal(derived.budget.auxiliaryLimit.toolCalls, 2)
  const custom = normalizeConfig({ budget: { defaultLimit: { tokensIn: 1000, tokensOut: 500 }, auxiliaryLimit: { tokensIn: 500 } } })
  assert.equal(custom.budget.auxiliaryLimit.tokensIn, 500)
  assert.equal(custom.budget.auxiliaryLimit.tokensOut, 100)
})

test('plugin opens the auxiliary account as a child of the session account', async (t) => {
  const dir = tmp(t, 'aux-account')
  const ctx = new FakeCtx([])
  t.after(() => cleanup(ctx, dir))
  apply(ctx, baseConfig(dir, {
    context: { progressiveTools: false },
    budget: { defaultLimit: { tokensIn: 1000, tokensOut: 500, toolCalls: 10 }, defaultMaxOutputTokens: 100 },
  }))
  const [stream] = ctx.listeners.get('llm/stream')
  const options = { provider: 'p', model: 'm', sessionId: 's-aux', purpose: 'auto-review', messages: [{ role: 'user', content: 'review this' }] }
  const iterable = stream(options, () => (async function* () {
    yield { type: 'usage', usage: { inputTokens: 120, outputTokens: 30 } }
  })())
  for await (const _chunk of iterable) { /* consume */ }
  const log = fs.readFileSync(path.join(dir, 'ledger', 'events.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line))
  const opened = log.filter((event) => event.type === 'account.opened').map((event) => event.data)
  const base = opened.find((account) => account.accountId === 'session:s-aux')
  const aux = opened.find((account) => account.accountId === 'session:s-aux:aux')
  assert.ok(base && aux)
  assert.equal(base.parentId, null)
  assert.equal(aux.parentId, 'session:s-aux')
  assert.equal(base.limits.tokensIn, 1000)
  assert.equal(aux.limits.tokensIn, 200)
  assert.equal(aux.limits.tokensOut, 100)
  const settled = log.filter((event) => event.type === 'budget.settled')
  assert.equal(settled.length, 1)
})


test('progressive disclosure is fail-open on an incomplete catalog and refreshes on tools/change', async (t) => {
  const dir = tmp(t, 'expose-late')
  const { agent, filters } = makeAgent('sess-late')
  const ctx = new FakeCtx([agent])
  t.after(() => cleanup(ctx, dir))
  // Hot-reload moment: only Cairnline's own tools are in the host catalog.
  apply(ctx, baseConfig(dir, { context: { progressiveTools: true, coreTools: ['read', 'pwsh'] } }))
  assert.equal(filters.length, 0, 'nothing known to hide yet: stay fail-open instead of allow-listing the incomplete catalog')
  // Built-ins and MCP tools register after attach; a tools/change event follows.
  ctx.tools.register({ name: 'read', description: 'Read a file' })
  ctx.tools.register({ name: 'pwsh', description: 'Run PowerShell' })
  ctx.tools.register({ name: 'godot_deploy', description: 'Deploy a Godot game export' })
  ctx.tools.register({ name: 'mcp__x__slow_tool', description: 'Unrelated tool' })
  await ctx.emit('tools/change')
  assert.equal(filters.length, 1)
  const deny = filters[0].filter.deny
  assert.ok(!deny.includes('read') && !deny.includes('pwsh'), 'core tools that registered late must survive')
  assert.ok(deny.includes('godot_deploy') && deny.includes('mcp__x__slow_tool'))
  const found = await ctx.tool('cairnline_tool_search').execute({ query: 'deploy godot' }, { agent })
  assert.ok(found.results.some((r) => r.name === 'godot_deploy'))
})

test('progressive disclosure merges the agent-scoped catalog (built-ins absent from the host view)', async (t) => {
  const dir = tmp(t, 'expose-agent-scope')
  const { agent, filters } = makeAgent('sess-scoped')
  agent.ctx.tools.getAll = () => [{ name: 'read', description: 'Read a file' }, { name: 'agent_only_tool', description: 'Only registered in the agent scope' }]
  const ctx = new FakeCtx([agent])
  t.after(() => cleanup(ctx, dir))
  apply(ctx, baseConfig(dir, { context: { progressiveTools: true, coreTools: ['read'] } }))
  assert.equal(filters.length, 1)
  assert.ok(!filters[0].filter.deny.includes('read'), 'core tool visible only to the agent scope is preserved')
  assert.ok(filters[0].filter.deny.includes('agent_only_tool'))
  const found = await ctx.tool('cairnline_tool_search').execute({ query: 'registered agent scope' }, { agent })
  assert.ok(found.results.some((r) => r.name === 'agent_only_tool'))
})

test('auxiliary model calls use a child sub-account that rolls up into the session total', async (t) => {
  const dir = tmp(t, 'aux-budget')
  const { agent } = makeAgent('sess-aux')
  const ctx = new FakeCtx([agent])
  t.after(() => cleanup(ctx, dir))
  apply(ctx, baseConfig(dir, {
    context: { progressiveTools: false },
    budget: {
      defaultLimit: { tokensIn: 100_000, tokensOut: 1000, toolCalls: 100 },
      auxiliaryLimit: { tokensIn: 50_000, tokensOut: 1000, toolCalls: 100 },
      defaultMaxOutputTokens: 100,
    },
  }))
  const [stream] = ctx.listeners.get('llm/stream')
  const drain = async (options, usage) => {
    const iterable = stream(options, () => (async function* () { yield { type: 'usage', usage } })())
    for await (const _chunk of iterable) { /* drain */ }
  }
  await drain({ provider: 'p', model: 'm', sessionId: 'sess-aux', purpose: 'conversation', messages: [{ role: 'user', content: 'hello' }] }, { inputTokens: 50, outputTokens: 10 })
  await drain({ provider: 'p', model: 'm', sessionId: 'sess-aux', purpose: 'auto-review', messages: [{ role: 'user', content: 'review this call' }] }, { inputTokens: 40_000, outputTokens: 5 })
  const summary = (await ctx.tool('cairnline_budget').execute({}, { agent })).summary
  assert.match(summary, /account=session:sess-aux \(session total: own \+ auxiliary\)\n/)
  assert.match(summary, /tokensIn settled\/reserved\/remaining: 40050\/0\/59950\n/)
  assert.match(summary, /own tokensIn settled\/reserved: 50\/0\n/)
  assert.match(summary, /auxiliaryAccount=session:sess-aux:aux/)
  assert.match(summary, /auxiliary tokensIn settled\/reserved\/remaining: 40000\/0\//)
  assert.match(summary, /budget-admin\.mjs/)
})

test('mission-scoped calls place the session under mission total and roll aux into it', async (t) => {
  const dir = tmp(t, 'mission-budget')
  const { agent } = makeAgent('sess-mission')
  const ctx = new FakeCtx([agent])
  t.after(() => cleanup(ctx, dir))
  apply(ctx, baseConfig(dir, {
    context: { progressiveTools: false },
    budget: {
      defaultLimit: { tokensIn: 100_000, tokensOut: 1000, toolCalls: 100 },
      defaultMaxOutputTokens: 100,
    },
  }))
  const [stream] = ctx.listeners.get('llm/stream')
  const drain = async (options, usage) => {
    const iterable = stream(options, () => (async function* () { yield { type: 'usage', usage } })())
    for await (const _chunk of iterable) { /* drain */ }
  }
  await drain({ provider: 'p', model: 'm', sessionId: 'sess-mission', missionId: 'mis-1', purpose: 'conversation', messages: [{ role: 'user', content: 'hello' }] }, { inputTokens: 50, outputTokens: 10 })
  await drain({ provider: 'p', model: 'm', sessionId: 'sess-mission', missionId: 'mis-1', purpose: 'auto-review', messages: [{ role: 'user', content: 'review this call' }] }, { inputTokens: 40_000, outputTokens: 5 })
  const summary = (await ctx.tool('cairnline_budget').execute({}, { agent })).summary
  assert.match(summary, /missionAccount=mission:mis-1:total/)
  assert.match(summary, /mission tokensIn settled\/reserved\/remaining: 40050\/0\/unlimited/)
  assert.match(summary, /mission costMicros \(CNY micros\): 0\/unlimited/)
  const events = fs.readFileSync(path.join(dir, 'ledger', 'events.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line))
  const opened = events.filter((event) => event.type === 'account.opened')
  const sessionOpened = opened.find((event) => event.data.accountId === 'session:sess-mission')
  const missionOpened = opened.find((event) => event.data.accountId === 'mission:mis-1:total')
  const auxOpened = opened.find((event) => event.data.accountId === 'session:sess-mission:aux')
  assert.equal(missionOpened.data.kind, 'mission')
  assert.equal(sessionOpened.data.parentId, 'mission:mis-1:total')
  assert.equal(auxOpened.data.parentId, 'session:sess-mission')
})

test('cairnline_mission binds an existing session, persists the mapping, and later calls auto-roll up', async (t) => {
  const dir = tmp(t, 'mission-coordinator')
  const { agent } = makeAgent('sess-bound')
  const ctx = new FakeCtx([agent])
  let ctx2 = null
  t.after(() => {
    try { ctx2?.dispose() } catch { /* already closed */ }
    try { ctx.dispose() } catch { /* already closed */ }
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* best effort */ }
  })
  apply(ctx, baseConfig(dir, {
    context: { progressiveTools: false },
    budget: {
      defaultLimit: { tokensIn: 100_000, tokensOut: 1000, toolCalls: 100 },
      defaultMaxOutputTokens: 100,
    },
  }))
  const [stream] = ctx.listeners.get('llm/stream')
  const drain = async (options, usage) => {
    const iterable = stream(options, () => (async function* () { yield { type: 'usage', usage } })())
    for await (const _chunk of iterable) { /* drain */ }
  }
  // Session account exists before binding.
  await drain({ provider: 'p', model: 'm', sessionId: 'sess-bound', purpose: 'conversation', messages: [{ role: 'user', content: 'before bind' }] }, { inputTokens: 50, outputTokens: 10 })
  const missionTool = ctx.tool('cairnline_mission')
  const created = await missionTool.execute({ action: 'create', missionId: 'm-bind', limits: { tokensIn: 100_000 } }, { agent })
  assert.match(created.summary, /mission created: mission:m-bind:total/)
  const bound = await missionTool.execute({ action: 'bind', missionId: 'm-bind', role: 'execution' }, { agent })
  assert.match(bound.summary, /bound session:sess-bound \(execution\) under mission:m-bind:total/)
  // Later calls carry no explicit missionId; the persisted mapping supplies it.
  await drain({ provider: 'p', model: 'm', sessionId: 'sess-bound', purpose: 'auto-review', messages: [{ role: 'user', content: 'review' }] }, { inputTokens: 40_000, outputTokens: 5 })
  const summary = (await ctx.tool('cairnline_budget').execute({}, { agent })).summary
  assert.match(summary, /missionAccount=mission:m-bind:total/)
  assert.match(summary, /mission tokensIn settled\/reserved\/remaining: 40050\/0\//)
  const mapping = JSON.parse(fs.readFileSync(path.join(dir, 'missions.json'), 'utf8'))
  assert.equal(mapping.missions['m-bind'].sessions['sess-bound'].role, 'execution')
  const events = fs.readFileSync(path.join(dir, 'ledger', 'events.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line))
  assert.ok(events.some((e) => e.type === 'account.reparented' && e.data.accountId === 'session:sess-bound' && e.data.parentId === 'mission:m-bind:total'))
  // Reload the plugin in a fresh context on the same data dir: mapping still resolves.
  ctx.dispose()
  ctx2 = new FakeCtx([agent])
  apply(ctx2, baseConfig(dir, { context: { progressiveTools: false } }))
  const [stream2] = ctx2.listeners.get('llm/stream')
  const drain2 = async (options, usage) => {
    const iterable = stream2(options, () => (async function* () { yield { type: 'usage', usage } })())
    for await (const _chunk of iterable) { /* drain */ }
  }
  await drain2({ provider: 'p', model: 'm', sessionId: 'sess-bound', purpose: 'conversation', messages: [{ role: 'user', content: 'after reload' }] }, { inputTokens: 10, outputTokens: 1 })
  const summary2 = (await ctx2.tool('cairnline_budget').execute({}, { agent })).summary
  assert.match(summary2, /missionAccount=mission:m-bind:total/)
  assert.match(summary2, /mission tokensIn settled\/reserved\/remaining: 40060\/0\//)
})

test('cairnline_workflow drives a mission and tools/execute auto-records effects for the claimed session', async (t) => {
  const dir = tmp(t, 'workflow')
  const { agent } = makeAgent('sess-wf')
  const ctx = new FakeCtx([agent])
  t.after(() => cleanup(ctx, dir))
  apply(ctx, baseConfig(dir, {
    context: { progressiveTools: false },
    budget: { defaultLimit: { tokensIn: 100_000, tokensOut: 1000, toolCalls: 100 }, defaultMaxOutputTokens: 100 },
  }))
  const wf = ctx.tool('cairnline_workflow')
  const revOf = (summary) => Number((summary.match(/revision=(\d+)/) ?? [])[1])
  let r = await wf.execute({ action: 'create', missionId: 'm-wf', goal: 'deliver' }, { agent })
  assert.match(r.summary, /status=draft revision=1/)
  r = await wf.execute({ action: 'plan', missionId: 'm-wf', tasks: [{ id: 'a', goal: 'do work', maxAttempts: 2 }] }, { agent })
  assert.match(r.summary, /tasks=a:pending@0/)
  r = await wf.execute({ action: 'arm', missionId: 'm-wf', expectedRevision: revOf(r.summary) }, { agent })
  assert.match(r.summary, /status=ready/)
  r = await wf.execute({ action: 'start', missionId: 'm-wf', expectedRevision: revOf(r.summary) }, { agent })
  assert.match(r.summary, /status=running/)
  r = await wf.execute({ action: 'claim', missionId: 'm-wf', taskId: 'a' }, { agent })
  const claimed = r.summary.match(/attempt=(\S+) epoch=(\d+) session=(\S+)/)
  assert.ok(claimed, r.summary)
  const attemptId = claimed[1]; const epoch = Number(claimed[2])
  assert.equal(claimed[3], 'sess-wf')
  // The plugin registered one tools/execute around-dispatch listener.
  const listeners = ctx.listeners.get('tools/execute') ?? []
  assert.equal(listeners.length, 1)
  const toolExec = { name: 'pwsh', arguments: { command: 'echo hi' }, callId: 'call-wf-1', agent }
  let nextCalls = 0
  const result = await listeners[0](toolExec, async () => { nextCalls++; return { isError: false, value: { output: 'hi' }, content: [] } })
  assert.equal(result.isError, false); assert.equal(nextCalls, 1)
  const missionEvents = fs.readFileSync(path.join(dir, 'mission', 'events.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line))
  const intents = missionEvents.filter((e) => e.type === 'effect.intent')
  const commits = missionEvents.filter((e) => e.type === 'effect.committed')
  assert.equal(intents.length, 1); assert.equal(commits.length, 1)
  assert.equal(intents[0].data.missionId, 'm-wf'); assert.equal(intents[0].data.attemptId, attemptId)
  assert.equal(intents[0].data.tool, 'pwsh'); assert.equal(intents[0].data.sideEffect, 'non-idempotent')
  assert.match(commits[0].data.resultDigest, /^sha256:[a-f0-9]{64}$/)
  // claim bound the calling session to the mission budget envelope.
  const budgetSummary = (await ctx.tool('cairnline_budget').execute({}, { agent })).summary
  assert.match(budgetSummary, /missionAccount=mission:m-wf:total/)
  // Same toolCallId is refused before next() after the effect was committed.
  await assert.rejects(() => listeners[0](toolExec, async () => { nextCalls++; return { isError: false, value: {} } }), (e) => e.code === 'EFFECT_REPLAYED')
  assert.equal(nextCalls, 1)
  // Complete the mission through the same tool.
  r = await wf.execute({ action: 'submit', missionId: 'm-wf', attemptId, epoch, output: { done: true } }, { agent })
  assert.match(r.summary, /submitted attempt=/)
  r = await wf.execute({ action: 'evaluate', missionId: 'm-wf', taskId: 'a', attemptId, epoch, verdict: 'pass', evidence: [{ hash: 'sha256:wf' }] }, { agent })
  assert.match(r.summary, /verdict=pass/)
  r = await wf.execute({ action: 'status', missionId: 'm-wf' }, { agent })
  assert.match(r.summary, /status=completed/)
})
