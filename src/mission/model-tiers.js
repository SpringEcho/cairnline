// SPDX-License-Identifier: MIT
// M4 tiered model routing + budget-aware degradation (ADR-0071).
// Tiers: strong > standard > cheap. Each tier is backed by a ModelRouter
// (local/external route config). Explicit degradation only; every fallback is
// reported in the result/tried trace and budget blocks fail closed.
import { ModelRouter } from './model-router.js'

export const TIER_ORDER = ['strong', 'standard', 'cheap']
export const MODEL_BUDGET_BLOCKED_CODE = 'MODEL_BUDGET_BLOCKED'
export const MODEL_DEGRADATION_REQUIRED_CODE = 'MODEL_DEGRADATION_REQUIRED'
export class TieredModelRouter {
  /** @param {{tiers?: Record<string, any>, routers?: Record<string, any>, routerFactory?: Function, budgetPressureThreshold?: number}} options */
  constructor(options = {}) {
    this.tierOrder = TIER_ORDER.filter((t) => options.tiers?.[t] || options.routers?.[t]); this.budgetPressureThreshold = Number.isFinite(options.budgetPressureThreshold) ? options.budgetPressureThreshold : 0.85
    const factory = typeof options.routerFactory === 'function' ? options.routerFactory : (cfg) => new ModelRouter(cfg); this.routers = {}
    for (const name of this.tierOrder) { const value = options.routers?.[name] ?? options.tiers?.[name]; this.routers[name] = value && typeof value.select === 'function' ? value : factory(value ?? {}) }
    if (this.tierOrder.length === 0) throw new TypeError('TieredModelRouter requires at least one tier among strong/standard/cheap')
  }
  status({ refresh = false } = {}) { const out = {}; for (const name of this.tierOrder) out[name] = this.routers[name].status({ refresh }); return { tiers: out, order: [...this.tierOrder], budgetPressureThreshold: this.budgetPressureThreshold } }
  /**
   * @param {{tier?: 'strong'|'standard'|'cheap', allowDegradation?: boolean, budget?: {hardExceeded?: boolean, pressure?: number, remaining?: any}|null, refresh?: boolean}} options
   */
  select(options = {}) {
    const requested = options.tier ?? 'standard'; const allow = options.allowDegradation !== false; const budget = options.budget ?? null; const tried = []
    if (!this.tierOrder.includes(requested)) throw Object.assign(new Error(`invalid model tier: ${requested}`), { code: 'MODEL_TIER_INVALID', requestedTier: requested })
    if (budget?.hardExceeded === true) { const e = new Error('model budget hard cap exceeded; refusing all tiers'); e.code = MODEL_BUDGET_BLOCKED_CODE; e.blocked = true; e.requestedTier = requested; throw e }
    let start = this.tierOrder.indexOf(requested); const pressure = Number.isFinite(budget?.pressure) ? budget.pressure : 0; let degradedForBudget = false
    if (pressure >= this.budgetPressureThreshold) { if (!allow) { const e = new Error(`model budget pressure ${pressure} >= ${this.budgetPressureThreshold}; degradation disabled`); e.code = MODEL_DEGRADATION_REQUIRED_CODE; e.blocked = true; e.requestedTier = requested; e.pressure = pressure; e.threshold = this.budgetPressureThreshold; throw e } degradedForBudget = true }
    // Step down one or more cheaper tiers while budget pressure is high (strong->standard->cheap; cheap stays cheap).
    if (degradedForBudget) start = Math.min(this.tierOrder.length - 1, start + 1)
    for (let i = start; i < this.tierOrder.length; i++) {
      const tier = this.tierOrder[i]
      try { const selection = this.routers[tier].select({ refresh: options.refresh === true }); const degraded = tier !== requested; tried.push({ tier, ok: true, route: selection.route, model: selection.model, degraded, reason: degradedForBudget && i === start ? 'budget-pressure' : degraded ? 'tier-unavailable' : null }); return { ok: true, tier, requestedTier: requested, degraded, degradedForBudget, route: selection.route, model: selection.model, baseUrl: selection.baseUrl ?? null, routeFallbackUsed: selection.fallbackUsed === true, tried, budget: budget ? { pressure, threshold: this.budgetPressureThreshold } : null } }
      catch (error) { tried.push({ tier, ok: false, code: error?.code ?? 'TIER_UNAVAILABLE', reason: error?.message ?? String(error), degraded: tier !== requested }); if (!allow) break }
    }
    const e = new Error(`no model tier available (requested ${requested}); tried ${tried.map((t) => `${t.tier}:${t.code ?? t.route ?? 'failed'}`).join(', ')}`); e.code = 'MODEL_UNAVAILABLE'; e.blocked = true; e.requestedTier = requested; e.tried = tried; throw e
  }
}

/**
 * Select a DSH provider/model tier for the plugin llm/stream hook.
 * Tier config shape: { strong:{provider,model}, standard:{provider,model}, cheap:{provider,model} }.
 */
export function selectDshModelTier({ tiers = {}, requestedTier = 'standard', allowDegradation = true, budgetPressure = 0, threshold = 0.85 } = {}) {
  if (!TIER_ORDER.includes(requestedTier)) { const e = new Error(`invalid model tier: ${requestedTier}`); e.code = 'MODEL_TIER_INVALID'; throw e }
  const available = TIER_ORDER.filter((t) => tiers?.[t]?.provider && tiers[t]?.model); if (!available.length) return null
  const pressure = Number.isFinite(budgetPressure) ? budgetPressure : 0; let start = TIER_ORDER.indexOf(requestedTier); let degradedForBudget = false
  // If requested tier isn't configured, start at nearest cheaper configured tier.
  while (start < TIER_ORDER.length && !available.includes(TIER_ORDER[start])) start++
  if (pressure >= threshold) { if (!allowDegradation) { const e = new Error(`model budget pressure ${pressure} >= ${threshold}; degradation disabled`); e.code = 'MODEL_DEGRADATION_REQUIRED'; e.blocked = true; throw e } degradedForBudget = true; start = Math.min(start + 1, TIER_ORDER.length - 1); while (start < TIER_ORDER.length && !available.includes(TIER_ORDER[start])) start++ }
  if (start >= TIER_ORDER.length) { if (!allowDegradation) return null; start = TIER_ORDER.length - 1; while (start >= 0 && !available.includes(TIER_ORDER[start])) start-- }
  if (start < 0) return null
  const tier = TIER_ORDER[start]; const cfg = tiers[tier]; const degraded = tier !== requestedTier
  return { tier, requestedTier, provider: String(cfg.provider), model: String(cfg.model), degraded, degradedForBudget }
}
