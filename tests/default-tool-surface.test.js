// SPDX-License-Identifier: MIT
// ADR-0083: default (lean) resident tool surface, memory discoverability, and
// backward compatibility of explicit presets.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { apply, defaultConfig, normalizeConfig, TOOL_PRESET_OPTIONAL } from '../src/index.js'
import { TokenEstimator } from '../src/context/tokenizer.js'

// The 24 resident tools vanilla DSH exposes in the headless mock profile
// (evals/reports/ab-mock.json). Only their names matter for restriction tests.
const VANILLA_TOOLS = [
  'apply_patch', 'create_goal', 'edit', 'get_goal', 'glob', 'grep', 'job_kill', 'job_list',
  'job_output', 'list_agents', 'pwsh', 'read', 'read_image', 'send_message', 'skill', 'subagent',
  'subagent_fork', 'todo_write', 'update_goal', 'wait_agent', 'web_fetch', 'web_search', 'workflow', 'write',
]

class FakeCtx {
  constructor(agent) {
    this.listeners = new Map(); this.effects = []; this.agent = agent
    this.registered = VANILLA_TOOLS.map((name) => ({ name, description: `${name} tool`, parameters: { type: 'object', properties: {} } }))
    this.tools = { registered: this.registered, register: (tool) => { this.registered.push(tool); return () => {} }, getAll: () => this.registered }
  }
  effect(fn) { const d = fn(); if (typeof d === 'function') this.effects.push(d); return d }
  dispose() { for (const d of this.effects.splice(0).reverse()) { try { d() } catch {} } }
  on(event, fn) { if (!this.listeners.has(event)) this.listeners.set(event, []); this.listeners.get(event).push(fn); return () => {} }
  get(name) { return name === 'agents' ? { list: () => (this.agent ? [this.agent] : []) } : undefined }
  tool(name) { const t = this.registered.find((x) => x.name === name); assert.ok(t, `missing tool ${name}`); return t }
}

function harness(dir, config, { withAgent = true } = {}) {
  const state = { deny: [] }
  const agent = withAgent ? {
    session: { id: 'surface-test-session' },
    ctx: { tools: { getAll: () => ctx.registered, restrict: ({ deny }) => { state.deny = [...deny]; return () => { state.deny = [] } } } },
  } : null
  const ctx = new FakeCtx(agent)
  apply(ctx, { dataDir: dir, context: { progressiveTools: withAgent }, policy: { ssrfResolveDns: false }, memory: { embedding: { provider: 'hash' } }, ...config })
  const residentNames = () => ctx.registered.map((t) => t.name).filter((name) => !state.deny.includes(name)).sort()
  return { ctx, agent, state, residentNames }
}

const temp = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cairnline-surface-')); t.after(() => { try { fs.rmSync(d, { recursive: true, force: true }) } catch {} }); return d }

test('default config selects lean; explicit and invalid preset normalization is stable', () => {
  assert.equal(defaultConfig().preset, 'lean')
  assert.equal(normalizeConfig({}).preset, 'lean')
  assert.equal(normalizeConfig({ preset: 'balanced' }).preset, 'balanced', 'explicit balanced keeps its historical meaning')
  assert.equal(normalizeConfig({ preset: 'minimal' }).preset, 'minimal')
  assert.equal(normalizeConfig({ preset: 'full' }).preset, 'full')
  assert.equal(normalizeConfig({ preset: 'no-such-preset' }).preset, 'lean')
  assert.deepEqual(Object.keys(TOOL_PRESET_OPTIONAL), ['minimal', 'lean', 'balanced', 'full'])
})

test('default registered Cairnline surface is 6 own tools including memory, with bounded schema cost', (t) => {
  const dir = temp(t); const { ctx, residentNames } = harness(dir, {}, { withAgent: false })
  try {
    const own = ctx.registered.map((tool) => tool.name).filter((name) => name.startsWith('cairnline_')).sort()
    assert.deepEqual(own, ['cairnline_budget', 'cairnline_memory', 'cairnline_mission', 'cairnline_tool_activate', 'cairnline_tool_search', 'cairnline_workflow'])
    assert.ok(residentNames().includes('cairnline_memory'), 'memory is explicitly registered in the default profile')
    const ownTools = ctx.registered.filter((tool) => tool.name.startsWith('cairnline_'))
    const ownSchemaTokens = new TokenEstimator().estimateTools(ownTools)
    assert.ok(ownSchemaTokens <= 1100, `default own-tool schema budget exceeded: ${ownSchemaTokens} > 1100`)
  } finally { ctx.dispose() }
})

test('default resident surface stays within 26 tools and keeps cairnline_memory visible and callable', async (t) => {
  const dir = temp(t); const { ctx, agent, residentNames } = harness(dir, {})
  try {
    const resident = residentNames()
    assert.ok(resident.length >= 24 && resident.length <= 26, `resident tool count ${resident.length} outside [24, 26]`)
    assert.ok(resident.includes('cairnline_memory'), 'memory must remain resident in the default preset')
    assert.ok(resident.includes('cairnline_tool_search') && resident.includes('cairnline_tool_activate'))
    for (const hidden of ['job_kill', 'job_list', 'job_output', 'read_image', 'workflow']) assert.ok(!resident.includes(hidden), `${hidden} should stay behind progressive disclosure`)

    // Memory is not just listed: the tool is callable in the default profile.
    const memory = ctx.tool('cairnline_memory')
    const remembered = await memory.execute({ action: 'remember', scope: 'mission', kind: 'semantic', content: 'default surface remembers alpha', summary: 'default-surface-alpha' })
    const rec = JSON.parse(remembered.summary)
    assert.ok(['active', 'approved'].includes(rec.status), `unexpected memory status ${rec.status}`)
    const recalled = await memory.execute({ action: 'recall', query: 'default surface remembers alpha', scope: 'mission', maxItems: 5 })
    assert.ok(recalled.summary.includes('default surface remembers alpha'), 'default-profile memory recall returns the stored record')

    // Progressive disclosure still works for hidden non-core tools.
    const search = await ctx.tool('cairnline_tool_search').execute({ query: 'job output' }, { agent })
    assert.ok(search.results.some((r) => r.name === 'job_output'))
    const activated = await ctx.tool('cairnline_tool_activate').execute({ names: ['job_output'] }, { agent })
    assert.deepEqual(activated.added, ['job_output'])
    assert.ok(residentNames().includes('job_output'), 'activated tool becomes resident')
  } finally { ctx.dispose() }
})

test('explicit presets keep their documentation semantics', (t) => {
  const dir = temp(t)
  const ownFor = (preset) => { const { ctx } = harness(dir, { preset }, { withAgent: false }); try { return ctx.registered.filter((tool) => tool.name.startsWith('cairnline_')).map((tool) => tool.name).sort() } finally { ctx.dispose() } }
  const minimal = ownFor('minimal'); const lean = ownFor('lean'); const balanced = ownFor('balanced'); const full = ownFor('full')
  assert.equal(minimal.length, 5); assert.ok(!minimal.includes('cairnline_memory'))
  assert.equal(lean.length, 6); assert.ok(lean.includes('cairnline_memory') && !lean.includes('cairnline_compact'))
  assert.equal(balanced.length, 7); assert.ok(balanced.includes('cairnline_memory') && balanced.includes('cairnline_compact'))
  assert.equal(full.length, 10)
  for (const name of ['cairnline_memory', 'cairnline_compact', 'cairnline_proposals', 'cairnline_dashboard', 'cairnline_isolation']) assert.ok(full.includes(name))
})
