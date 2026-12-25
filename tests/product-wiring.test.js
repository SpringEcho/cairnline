// SPDX-License-Identifier: MIT
// ADR-0077: product-path wiring tests (tiered routing on llm/stream + compact/dashboard/isolation tools).
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { apply, selectDshModelTier } from '../src/index.js'

class FakeCtx {
  constructor() { this.listeners = new Map(); this.effects = []; this.agents = []; this.tools = { registered: [], register: (tool) => { this.tools.registered.push(tool); return () => {} }, getAll() { return this.tools.registered } } }
  effect(fn) { const d = fn(); if (typeof d === 'function') this.effects.push(d); return d }
  dispose() { for (const d of this.effects.splice(0).reverse()) { try { d() } catch {} } }
  on(event, fn) { if (!this.listeners.has(event)) this.listeners.set(event, []); this.listeners.get(event).push(fn); return () => {} }
  get() { return undefined }
  tool(name) { const t = this.tools.registered.find((x) => x.name === name); assert.ok(t, `missing tool ${name}`); return t }
}
const temp = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cairnline-product-')); t.after(() => { try { fs.rmSync(d, { recursive: true, force: true }) } catch {} }); return d }
const configFor = (dir, extra = {}) => ({ dataDir: dir, preset: 'full', context: { progressiveTools: false }, policy: { ssrfResolveDns: false }, ...extra })

test('selectDshModelTier picks configured tier, degrades under budget pressure, and fails closed when degradation disabled', () => {
  const tiers = { strong: { provider: 'p', model: 'strong-m' }, standard: { provider: 'p', model: 'standard-m' }, cheap: { provider: 'p', model: 'cheap-m' } }
  assert.deepEqual(selectDshModelTier({ tiers, requestedTier: 'strong', budgetPressure: 0.1 }), { tier: 'strong', requestedTier: 'strong', provider: 'p', model: 'strong-m', degraded: false, degradedForBudget: false })
  const d = selectDshModelTier({ tiers, requestedTier: 'strong', budgetPressure: 0.9, threshold: 0.85 }); assert.equal(d.tier, 'standard'); assert.equal(d.degraded, true); assert.equal(d.degradedForBudget, true)
  assert.throws(() => selectDshModelTier({ tiers, requestedTier: 'strong', budgetPressure: 0.9, threshold: 0.85, allowDegradation: false }), (e) => e.code === 'MODEL_DEGRADATION_REQUIRED')
  assert.equal(selectDshModelTier({ tiers: {}, requestedTier: 'standard', budgetPressure: 0 }), null)
})

test('plugin llm/stream hook applies TieredModelRouter config and degrades at live ledger pressure', async (t) => {
  const dir = temp(t); const ctx = new FakeCtx(); apply(ctx, configFor(dir, { budget: { mode: 'advisory', defaultLimit: { tokensIn: 100, tokensOut: 1000 }, defaultMaxOutputTokens: 10 }, modelRouting: { enabled: true, provider: 'p', defaultTier: 'strong', allowDegradation: true, budgetPressureThreshold: 0.4, tiers: { strong: { provider: 'p', model: 'strong-m' }, standard: { provider: 'p', model: 'standard-m' }, cheap: { provider: 'p', model: 'cheap-m' } } } }))
  try { const [stream] = ctx.listeners.get('llm/stream'); const make = (model) => ({ provider: 'p', model, sessionId: 's-route', messages: [{ role: 'user', content: 'hello' }] }); const consume = async (opts) => { const it = stream(opts, () => (async function* () { yield { type: 'usage', usage: { inputTokens: 50, outputTokens: 5 } } })()); for await (const _ of it) {} return opts }
    const first = await consume(make('caller-model')); assert.equal(first.provider, 'p'); assert.equal(first.model, 'strong-m', 'requested tier overrides incoming model for configured provider')
    const second = await consume(make('caller-model')); assert.equal(second.provider, 'p'); assert.equal(second.model, 'standard-m', 'ledger pressure degrades strong -> standard')
  } finally { ctx.dispose() }
})

test('plugin exposes compact/dashboard/isolation tools through the product surface', async (t) => {
  const dir = temp(t); const ctx = new FakeCtx(); apply(ctx, configFor(dir)); try {
    const wf = ctx.tool('cairnline_workflow'); await wf.execute({ action: 'create', missionId: 'm-prod', goal: 'ship product wiring' }, { agent: { session: { id: 'op' } } }); await wf.execute({ action: 'plan', missionId: 'm-prod', tasks: [{ id: 't1', goal: 'wire tools' }] }, { agent: { session: { id: 'op' } } })
    const compact = await ctx.tool('cairnline_compact').execute({ missionId: 'm-prod', maxTokens: 500 }, {}); assert.match(compact.summary, /\[Structured compaction\]/); assert.match(compact.summary, /ship product wiring/)
    const dash = await ctx.tool('cairnline_dashboard').execute({}, {}); const state = JSON.parse(dash.summary); assert.ok(Array.isArray(state.missions)); assert.ok(state.missions.some((m) => m.id === 'm-prod'))
    const iso = await ctx.tool('cairnline_isolation').execute({}, {}); const info = JSON.parse(iso.summary); assert.equal(info.mode, 'container'); assert.equal(typeof info.blocked, 'boolean'); assert.equal(info.worktreeFallbackAllowed, false)
  } finally { ctx.dispose() }
})

test('community presets bound the default tool surface: minimal < lean < balanced < full', (t) => {
  const dir = temp(t); const namesFor = (preset) => { const ctx = new FakeCtx(); apply(ctx, configFor(dir, { preset })); const names = ctx.tools.registered.map((x) => x.name); ctx.dispose(); return names }
  const minimal = namesFor('minimal'); const lean = namesFor('lean'); const balanced = namesFor('balanced'); const full = namesFor('full')
  assert.ok(!minimal.includes('cairnline_memory') && !minimal.includes('cairnline_compact')); assert.ok(minimal.includes('cairnline_workflow'))
  assert.ok(lean.includes('cairnline_memory')); assert.ok(!lean.includes('cairnline_compact') && !lean.includes('cairnline_proposals') && !lean.includes('cairnline_dashboard') && !lean.includes('cairnline_isolation'))
  assert.ok(balanced.includes('cairnline_memory') && balanced.includes('cairnline_compact')); assert.ok(!balanced.includes('cairnline_proposals') && !balanced.includes('cairnline_dashboard') && !balanced.includes('cairnline_isolation'))
  assert.ok(!lean.includes('missing-preset-tool'))
  for (const n of ['cairnline_memory', 'cairnline_compact', 'cairnline_proposals', 'cairnline_dashboard', 'cairnline_isolation']) assert.ok(full.includes(n))
  assert.ok(minimal.length < lean.length && lean.length < balanced.length && balanced.length < full.length)
})
