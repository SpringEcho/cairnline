> [中文](0071-tiered-model-routing-degradation.md) | English

# ADR-0071: M4 Model Tiered Routing and Budget-Aware Degradation

- Status: Accepted; Date: 2026-12-20; Milestone: M4 `0.4.0-alpha.0`

## Implement `src/mission/model-tiers.js`

- `TIER_ORDER = ['strong','standard','cheap']`; `TieredModelRouter({tiers|routers, routerFactory?, budgetPressureThreshold=0.85})`
  - Each tier wraps a `ModelRouter` (local/external routing, probe, and fallback follow ADR-0040); `status({refresh})` aggregates the status of each tier.
  - `select({tier='standard', allowDegradation=true, budget?, refresh?})`:
    - Invalid tier → `MODEL_TIER_INVALID`;
    - `budget.hardExceeded=true` → `MODEL_BUDGET_BLOCKED` (fail closed, do not call any tier);
    - `budget.pressure >= threshold`: if `allowDegradation:false` → `MODEL_DEGRADATION_REQUIRED`; otherwise degrade to the next cheaper tier (strong→standard→cheap; cheap stays at cheap), returning `degraded=true, degradedForBudget=true`;
    - When the requested tier is unavailable (`MODEL_UNAVAILABLE`), try lower tiers in the order strong→standard→cheap, with `tried` recording ok/code/reason/degraded for each tier; if all are unavailable, throw `MODEL_UNAVAILABLE` with tried; if `allowDegradation:false`, do not degrade and throw directly;
    - Returns `{ok,tier,requestedTier,degraded,degradedForBudget,route,model,baseUrl,routeFallbackUsed,tried,budget}`.
- Exports `TieredModelRouter`, `TIER_ORDER`, `MODEL_BUDGET_BLOCKED_CODE`, `MODEL_DEGRADATION_REQUIRED_CODE`.
- Evidence: `tests/model-tiers.test.js` **3/3** (tier selection/status/invalid tier; unavailable tier degradation + tried trace + failure when degradation is disallowed; budget pressure degradation, hard limit blocking, all unavailable MODEL_UNAVAILABLE).

## Still Not Completed

- TieredModelRouter has not yet been wired into the real LLM execution path / automatic passing of budget ledger pressure (currently the caller can pass budget); no automatic tier selection strategy based on task type/cost budget has been implemented; real provider calls have no key.
