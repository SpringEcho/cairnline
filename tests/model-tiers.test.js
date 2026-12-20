// SPDX-License-Identifier: MIT
// ADR-0071: tiered model router + budget-aware degradation tests.
import test from 'node:test'
import assert from 'node:assert/strict'
import { ModelRouter } from '../src/mission/model-router.js'
import { TieredModelRouter, MODEL_BUDGET_BLOCKED_CODE, MODEL_DEGRADATION_REQUIRED_CODE } from '../src/mission/model-tiers.js'

const route = (name, available = true, fallback = 'external') => { const mk = (r, model) => ({ enabled: true, baseUrl: `http://${r}.local/v1`, model, probe: () => true }); return new ModelRouter({ local: mk(name, `${name}-local`), external: mk(name, `${name}-external`), fallback, defaultRoute: 'local' }) }
const tiers = () => ({ strong: route('strong'), standard: route('standard'), cheap: route('cheap') })

test('TieredModelRouter selects requested tier and reports route/model/order', () => {
  const r = new TieredModelRouter({ tiers: tiers() }); const s = r.select({ tier: 'standard' }); assert.equal(s.ok, true); assert.equal(s.tier, 'standard'); assert.equal(s.degraded, false); assert.equal(s.route, 'local'); assert.equal(s.model, 'standard-local'); assert.equal(s.routeFallbackUsed, false); assert.ok(r.status().order.join(',') === 'strong,standard,cheap'); assert.throws(() => r.select({ tier: 'ultra' }), (e) => e.code === 'MODEL_TIER_INVALID')
})

test('unavailable requested tier degrades to cheaper tier and records tried trace; degradation disabled fails', () => {
  const bad = new ModelRouter({ local: null, external: null, fallback: 'none' }); const r = new TieredModelRouter({ tiers: { strong: bad, standard: route('standard'), cheap: route('cheap') } }); const s = r.select({ tier: 'strong' }); assert.equal(s.tier, 'standard'); assert.equal(s.degraded, true); assert.equal(s.degradedForBudget, false); assert.equal(s.tried[0].tier, 'strong'); assert.equal(s.tried[0].ok, false); assert.equal(s.tried[0].code, 'MODEL_UNAVAILABLE'); assert.equal(s.tried[1].tier, 'standard')
  assert.throws(() => r.select({ tier: 'strong', allowDegradation: false }), (e) => e.code === 'MODEL_UNAVAILABLE' && e.tried.length === 1)
})

test('budget pressure degrades one tier, hard cap blocks all tiers, all unavailable throws explicit MODEL_UNAVAILABLE', () => {
  const r = new TieredModelRouter({ tiers: tiers(), budgetPressureThreshold: 0.8 }); const s = r.select({ tier: 'strong', budget: { pressure: 0.9 } }); assert.equal(s.tier, 'standard'); assert.equal(s.degraded, true); assert.equal(s.degradedForBudget, true); assert.equal(s.budget.threshold, 0.8)
  const std = r.select({ tier: 'standard', budget: { pressure: 0.9 } }); assert.equal(std.tier, 'cheap'); assert.equal(std.degraded, true); assert.equal(std.degradedForBudget, true)
  assert.throws(() => r.select({ tier: 'strong', budget: { pressure: 0.9 }, allowDegradation: false }), (e) => e.code === MODEL_DEGRADATION_REQUIRED_CODE && e.threshold === 0.8)
  assert.throws(() => r.select({ tier: 'cheap', budget: { pressure: 0.99, hardExceeded: true } }), (e) => e.code === MODEL_BUDGET_BLOCKED_CODE)
  const none = new TieredModelRouter({ tiers: { strong: new ModelRouter({ local: null, external: null, fallback: 'none' }) } }); assert.throws(() => none.select({ tier: 'strong' }), (e) => e.code === 'MODEL_UNAVAILABLE' && e.tried.length === 1)
  const ok = r.select({ tier: 'strong', budget: { pressure: 0.2 } }); assert.equal(ok.tier, 'strong'); assert.equal(ok.degraded, false)
})
