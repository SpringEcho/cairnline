# ADR-0071：M4 模型分层路由与预算感知降级

> [English](0071-tiered-model-routing-degradation.en.md) | 中文

- 状态：Accepted；日期：2026-12-20；里程碑：M4 `0.4.0-alpha.0`

## 实现 `src/mission/model-tiers.js`

- `TIER_ORDER = ['strong','standard','cheap']`；`TieredModelRouter({tiers|routers, routerFactory?, budgetPressureThreshold=0.85})`
  - 每个 tier 包一个 `ModelRouter`（local/external 路由、probe、fallback 沿用 ADR-0040）；`status({refresh})` 汇总各 tier 状态。
  - `select({tier='standard', allowDegradation=true, budget?, refresh?})`：
    - 非法 tier → `MODEL_TIER_INVALID`；
    - `budget.hardExceeded=true` → `MODEL_BUDGET_BLOCKED`（fail closed，不调用任何 tier）；
    - `budget.pressure >= threshold`：若 `allowDegradation:false` → `MODEL_DEGRADATION_REQUIRED`；否则向更便宜一档降级（strong→standard→cheap；cheap 保持在 cheap），返回 `degraded=true, degradedForBudget=true`；
    - 请求 tier 不可用（`MODEL_UNAVAILABLE`）时按 strong→standard→cheap 尝试更低档，`tried` 记录每档 ok/code/reason/degraded；全不可用抛 `MODEL_UNAVAILABLE` 带 tried；`allowDegradation:false` 不降级直接抛；
    - 返回 `{ok,tier,requestedTier,degraded,degradedForBudget,route,model,baseUrl,routeFallbackUsed,tried,budget}`。
- 导出 `TieredModelRouter`、`TIER_ORDER`、`MODEL_BUDGET_BLOCKED_CODE`、`MODEL_DEGRADATION_REQUIRED_CODE`。
- 证据：`tests/model-tiers.test.js` **3/3**（选档/状态/非法 tier；不可用档降级+tried trace+禁止降级失败；预算压力降级、硬上限阻断、全不可用 MODEL_UNAVAILABLE）。

## 仍未完成

- 尚未把 TieredModelRouter 接入真实 LLM 执行路径/预算 ledger pressure 自动传入（当前可由调用方传 budget）；未做按任务类型/成本预算自动选档策略；真实 provider 调用无 key。
