> [中文](0014-g4-official-pricing-and-mission-parent.md) | English

# ADR-0014: G4 Official Price Table, G3 Formal Cost Report, and Mission Parent Account

- Status: Accepted
- Date: 2026-12-20
- Milestone: M2 (ADR-0010 Gate G3 Cost Item / G4)

## 1. Official DeepSeek Price Table (G4a)

Price source: [DeepSeek API Docs · Models & Pricing](https://api-docs.deepseek.com/zh-cn/quick_start/pricing) (retrieved 2026-12-20). Official pricing is denominated in CNY per million tokens, differentiated by Beijing time peak/off-peak and cache hit/miss:

| Model | Period | Cache Hit Input ¥/M | Cache Miss Input ¥/M | Output ¥/M |
|---|---|---:|---:|---:|
| deepseek-flash | Peak | 0.04 | 2 | 8 |
| deepseek-flash | Off-peak | 0.02 | 1 | 4 |
| deepseek-v4-pro | Peak | 0.30 | 9.0 | 27.0 |
| deepseek-v4-pro | Off-peak | 0.15 | 4.5 | 13.5 |

- Peak: Beijing time Monday to Friday 09:00–12:00, 14:00–18:00, excluding Chinese statutory holidays; all other times (including weekends and statutory holidays all day) are off-peak.
- **Decisions**:
  1. `PriceTable` supports both the legacy flat pricing (per million tokens, default USD, compatible with existing tests/custom setups) and the new `peak`/`offPeak` time-based pricing; `priceUsage(route, usage, { at })` selects the period based on `at` (defaults to current time); `estimateCost(..., { at })` estimates the reservation using the selected period's **cache-miss input price + output price**.
  2. The default price table in `src/config.js` includes official CNY pricing for `deepseek-official/deepseek-flash` and `deepseek-official/deepseek-v4-pro`; `budget.pricing` records `currency: CNY`, `effectiveFrom: 2026-12-20`, source URL, and `timezone: Asia/Shanghai`. **Chinese statutory holidays are not hardcoded**; they are updated by the user via `budget.pricing.holidays` (YYYY-MM-DD list); weekend and time-period rules are built in.
  3. The meaning of `costMicros` follows the price table currency: under the default official table it is **micro-CNY** (1 CNY = 1,000,000 micro-CNY), and the amount rows of `cairnline_budget` display the current currency. Legacy custom USD flat price tables still work in micro-USD, but a single ledger should maintain one currency.
  4. At settlement, `BudgetLedger.usageBuckets` selects the period using `this.now()` and prices actual cache-miss/cache-hit/output tokens; historical ledgers are not recalculated.
- **G3 Formal Cost Report** (`scripts/cost-report.mjs` → `evals/reports/g3-cost.{json,md}`): calculated from the formal two-fixture token totals in `g3-real-ab.json`; the report generation time 2026-12-20 is a Sunday, so **offPeak** is selected:
  - longContext vanilla ¥0.566129, Cairnline ¥0.566139;
  - mcpCatalog vanilla ¥0.003598, Cairnline ¥0.003172;
  - Formal run total **¥1.139038 CNY** (vanilla ¥0.569727, Cairnline ¥0.569311). Excludes earlier trial runs; this is calculated at official list prices from captured usage, and actual bills may include discounts/taxes.
  - Interpretation: long-session cost is nearly identical (Cairnline outputs 25 more tokens, offsetting a small input saving); the large MCP scenario is significantly cheaper (about −12%).

## 2. Mission Parent Account (G4b)

- Goal: `mission:<id>:total` becomes the unified parent envelope for execution, evaluation, and aux, reusing `BudgetLedger`'s existing ancestor-chain checks and subtree roll-up without creating a separate ledger.
- **Decisions**:
  1. Add `src/budget/mission.js`: `missionAccountId(id)` → `mission:<id>:total`; `openMissionAccount(ledger, id, {limits})` (defaults to **unlimited** when limits are not passed; only explicit limits form a mission hard cap); `openMissionChild(..., role, childId)` directly attaches execution/evaluation child accounts; `openSessionUnderMission(...)` attaches the session account under the mission total, and its `:aux` child account naturally rolls up to the mission via the session.
  2. The plugin `llm/stream` accepts `options.missionId` (the integration point for M2 Mission Runtime): on first encounter it ensures `mission:<id>:total` exists and sets the `parentId` of `session:<id>` to that mission total; aux accounts such as `auto-review` remain under the session. Legacy calls without `missionId` keep their original behavior entirely.
  3. When the session parent account is a mission, `cairnline_budget` additionally displays `missionAccount=...` and the mission's aggregated token/cost/pressure.
  4. Enforcement semantics follow the global `budget.mode`: the default `advisory` only records without blocking; under `enforce`, explicit limits on the mission total reject over-reservations in the ancestor-chain check (scopeAccountId points to the mission). Mission Runtime is not yet implemented, so this is currently the ledger + plugin seam + tests, not a full integration with the runtime task engine.
- **Explicit semantics of wallMs**: `wallMs` remains a **display-only** metric, is not included in `RESERVABLE_BUCKETS`, and will not hard-block at ledger reservation as time passes; the window is computed from account creation (`wallStartAt`). True wall-clock deadlines/timeouts at the mission level are the responsibility of the future Mission Runtime scheduler; the ledger's hard buckets remain only `tokensIn` / `tokensOut` / `costMicros` / `toolCalls` (cost is driven by the price table).
- Tests (46/46): official peak/off-peak period boundaries (09:00/12:00/14:00/18:00, weekends, holiday configuration, v4-pro), flat price compatibility, mission execution+evaluation child account roll-up and cross-child over-limit rejection, session aux child account roll-up to mission rejection, plugin `missionId` account-opening relationship and budget tool summary.

## 3. Gate Status

- **G4a Cost Accounting**: Real official price table + G3 monetary cost report completed.
- **G4b Mission Parent Account**: Ledger API, plugin `missionId` seam, summary/tests completed; formal G4 closure still awaits Mission Runtime actually creating execution/evaluation accounts and passing `missionId`.
- **G3**: Monetary cost item added (table above); crash recovery rate and dedicated security rejection cases are still missing, so formal G3 closure is pending.
- **wallMs**: Semantics clarified as display-only, non-hard-blocking (see above).
