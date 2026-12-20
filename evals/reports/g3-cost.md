# G3 formal-run cost report (official DeepSeek list price)

- source token report: `evals/reports/g3-real-ab.json` (generated 2026-12-20T04:11:43.387Z)
- price source: https://api-docs.deepseek.com/zh-cn/quick_start/pricing (effective 2026-12-20; CNY per 1M tokens)
- schedule selected at 2026-12-20T04:11:43.387Z: **offPeak** (Beijing time; weekends are off-peak)
- route: `deepseek-official/deepseek-flash`; unit: 1 CNY = 1,000,000 micro-CNY.

| Fixture | Variant | Cache-miss input | Cache-hit input | Output | Schedule | Cost (CNY) | Cost (micro-CNY) |
|---|---|---:|---:|---:|---|---:|---:|
| longContext | vanilla | 549828 | 786048 | 145 | offPeak | ¥0.566129 | 566129 |
| longContext | cairnline | 549779 | 784000 | 170 | offPeak | ¥0.566139 | 566139 |
| mcpCatalog | vanilla | 2476 | 34304 | 109 | offPeak | ¥0.003598 | 3598 |
| mcpCatalog | cairnline | 2278 | 11520 | 166 | offPeak | ¥0.003172 | 3172 |

**Total formal G3 run cost: ¥1.139038 CNY (1139038 micro-CNY)**; vanilla ¥0.569727, Cairnline ¥0.569311.

> List-price calculation from captured token usage in the formal two-fixture G3 report; excludes preliminary tuning/trial runs. Provider invoices may include discounts/taxes. Official Chinese public holidays are not hard-coded; pass them via `budget.pricing.holidays`.
