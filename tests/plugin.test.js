// SPDX-License-Identifier: MIT
// Plugin integration tests with a fake Cordis-like host: verifies the wiring
// (event listeners, tool registration, restrictions) without touching a live profile.

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { apply } from '../src/index.js'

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
  const allow = filters[0].filter.allow
  assert.ok(allow.includes('read') && allow.includes('pwsh'))
  assert.ok(allow.includes('cairnline_tool_search') && allow.includes('cairnline_tool_activate'))
  assert.ok(!allow.includes('godot_deploy'))
  assert.ok(!allow.some((n) => n === '' || n === undefined))

  const search = ctx.tool('cairnline_tool_search')
  const found = await search.execute({ query: 'deploy a godot game' }, { agent })
  assert.ok(found.results.some((r) => r.name === 'godot_deploy'))
  assert.ok(!found.results.some((r) => r.name === 'read'), 'already active tools are not suggested again')

  const activate = ctx.tool('cairnline_tool_activate')
  const activated = await activate.execute({ names: ['godot_deploy', 'no_such_tool'] }, { agent })
  assert.deepEqual(activated.added, ['godot_deploy'])
  assert.deepEqual(activated.unknown, ['no_such_tool'])
  assert.equal(filters.length, 1, 'old restriction must be disposed before re-applying')
  assert.ok(filters[0].filter.allow.includes('godot_deploy'))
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
})

test('plugin refuses a model stream when the reservation exceeds the hard cap', async (t) => {
  const dir = tmp(t, 'cap')
  const ctx = new FakeCtx([])
  t.after(() => cleanup(ctx, dir))
  apply(ctx, baseConfig(dir, {
    context: { progressiveTools: false },
    budget: { defaultLimit: { tokensIn: 2, tokensOut: 1000 }, defaultMaxOutputTokens: 100 },
  }))
  const [stream] = ctx.listeners.get('llm/stream')
  assert.throws(() => stream({
    provider: 'p', model: 'm', sessionId: 's-cap', messages: [{ role: 'user', content: 'this prompt is definitely longer than two tokens' }],
  }, () => (async function* () {})()), (error) => error.code === 'CAIRNLINE_BUDGET_EXHAUSTED')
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
