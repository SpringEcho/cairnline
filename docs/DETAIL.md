# Cairnline (M1 alpha + M1.1 hardening)

Cairnline is the durable mission layer for DeepSeek Harness (DSH). M1 delivers the first working bundle: budget accounting, context-economy helpers, policy guards and a deterministic evaluation harness. Mission Runtime, durable orchestration and container isolation arrive in M2/M3 (see the [design](DESIGN.md) and [ADR-0009](adr/0009-m11-budget-rollup-and-emergency-limits.md)).

**Status: M1 closed as M1.1 usable (0.1.1-alpha.0) — partial scope; M2 in progress.** Under [ADR-0010](adr/0010-m1-closure-and-m2-gates.md) the unmet M1 exit items moved to M2 gates. **G1–G4 are now passed within their documented scopes** (ADR-0013/0014/0015): G1 skill-catalog compaction (A; auto top-k future), G2 adaptive calibration mean error ≤3% (A; exact tokenizer future), G3 real A/B baseline + official CNY monetary cost + crash-consistency recovery 3/3 + security denials 4/4, G4 official pricing + `mission:<id>:total` parent account wired through `MissionBudgetCoordinator`, `account.reparented` and `cairnline_mission`. G3 recovery covers ledger/session/mission state rebuilt from JSONL, not a full task checkpoint engine. The next M2 body of work is Mission Runtime (persistent task state machine, evaluator, task-level recovery orchestration).

## What this alpha includes

- **Budget ledger** — JSONL append-only source of truth with a rebuildable SQLite projection. Every LLM stream reserves budget before dispatch and settles against provider usage; tool calls are counted after completion.
  - **Session total (parent) + auxiliary child**: conversation calls use `session:<id>`; auxiliary calls such as `auto-review` and `session-title` use `session:<id>:aux`. The parent's limit covers the whole subtree (`own + aux + any descendants`); the aux child has its own sub-limit, default **20%** of the default session limits (`budget.auxiliaryShare = 0.2`; override per bucket with `budget.auxiliaryLimit`). Historical aux accounts without a stored `parentId` infer the parent from the `:aux` suffix and are also rolled up (no ledger rewrite).
  - **Mission parent (G4b, ADR-0015)**: `src/budget/mission.js` provides `missionAccountId`, `openMissionAccount`, `openMissionChild`, `openSessionUnderMission`; `src/runtime/mission-budget.js` (`MissionBudgetCoordinator`) persists session→mission bindings in `$DSH_HOME/cairnline/missions.json`; the ledger records audited `account.reparented` events to move existing session accounts under a mission without rewriting history. `cairnline_mission` (`create`/`bind`/`limits`/`status`) or `options.missionId` places `session:<id>` under `mission:<id>:total`; the session's `:aux` child plus execution/evaluation children all roll up into the mission total. Mission total is unlimited unless explicit limits are set; `budget.mode: enforce` makes those limits binding via the existing ancestor check.`cairnline_budget` shows the mission summary when present. Crash-consistency fixtures (`evals/suites/g3-recovery.mjs`, 3/3 pass) verify orphan reservations and mission/aux rollup after a restart from JSONL.
  - **Default `budget.mode: advisory` (ADR-0011)**: every LLM stream is still reserved/settled and recorded, and `cairnline_budget` reports limits/pressure, but limits never block the stream. Set `budget.mode: enforce` to opt into hard caps; only then does `CAIRNLINE_BUDGET_EXHAUSTED` fail closed at the LLM seam (`llm/stream`). Tool calls are never denied for budget reasons in either mode, so the agent can still inspect the ledger and repair its workspace. In enforce mode raise limits with `node scripts/budget-admin.mjs raise --session <id> --tokens-in <n>` while Cairnline is unloaded, then reload/restart DSH.
  - **Defaults (M1.1 emergency values, not benchmarked)**: `tokensIn` 100,000,000, `tokensOut` 2,000,000, `costMicros` 50,000,000 (= ¥50 under the default CNY price table), `toolCalls` 5,000, `wallMs` 86,400,000. Aux defaults: 20,000,000 / 400,000 / 10,000,000 / 1,000.
  - **Official pricing (G4a, ADR-0014)**: default `budget.prices` ships DeepSeek official CNY prices per 1M tokens for `deepseek-official/deepseek-flash` and `deepseek-official/deepseek-v4-pro`, with **peak/off-peak** schedules (Beijing Mon–Fri 09:00–12:00 & 14:00–18:00 peak; weekends/other hours off-peak; holidays configurable via `budget.pricing.holidays`). `costMicros` is micro-CNY (1 CNY = 1,000,000 micro-CNY) under this default; legacy flat USD tables still work when `pricing.currency` is USD. Cached-hit input, cache-miss input and output are priced separately; reservation uses the selected period's uncached input + output price, settlement uses actual buckets at `this.now()`.
  - **What is actually enforced today**: in `budget.mode: enforce` only, `tokensIn`, `tokensOut`, `toolCalls` and priced `costMicros` are checked at reservation; in default `advisory` mode limits are reported but never block. `wallMs` is computed/shown only and is **never** a hard reservation gate (counted from account creation); mission wall-clock deadlines belong to the future Mission Runtime scheduler. `costMicros` remains 0 for routes without a configured price (unknown routes are flagged by `PriceTable`).
- **CJK-aware token accounting** — a built-in *estimator* that charges CJK code points ~1 token each instead of DSH's fixed 4-chars/token heuristic, counts tool schemas and system prompt, and accepts per-route tokenizer adapters plus a usage calibrator. **No exact tokenizer ships in the box.** M2 adds `AdaptiveCalibration` (ADR-0012): per `purpose|route` rolling median of `actual/raw` ratios (window 40, minSamples 3, clamp 0.5–2.0), persisted as numbers only at `$DSH_HOME/cairnline/token-calibration.json`, applied to the reserved prompt estimate. Online replay on live usage (2026-12-20): conversation mean abs error 5.06% → **0.77%** (max per-call 9.33% still >3%), auto-review 11.91% → **1.92%** (max 3.53%); session-title sample too small. Mean-error target met; max-per-call target and exact tokenizer remain open for review (G2).
- **Progressive tool disclosure** — core tools stay visible; other tools are hidden per agent via DSH's scoped `tools.restrict({ deny })`. The deny-list is built from the cumulative union of the host catalog and the agent-scoped catalog (built-ins may be absent from the host view), refreshed on `tools/change`, and fails open when the catalog is incomplete: it never hides a tool it has not observed. `cua_run_code` is part of the default core set. The model can call `cairnline_tool_search` with an intent and `cairnline_tool_activate` with the names it needs.
- **Policy engine + approval memory** — declarative `allow` / `ask` / `deny` rules over tool names and arguments. Once a human approves an `ask` via DSH's normal approval flow, Cairnline remembers a scoped grant (session + exact argument digest, TTL and use count); grants are persisted, consumed and revocable. Deny rules cannot be granted away.
- **SSRF guard** — blocks `web_fetch` to loopback, private, link-local, carrier-grade NAT, documentation, benchmark, multicast and reserved ranges, cloud metadata endpoints, local/internal hostnames, non-HTTP(S) schemes, and IPv4-embedded IPv6 transition forms. Optional DNS resolution checks every returned address.
- **Status tools** — `cairnline_budget` returns the session-total ledger summary (own + auxiliary), mission summary when bound, direct conversation spend and auxiliary child summary; `cairnline_mission` manages mission creation/binding/limits/status.
- **Evaluation harness** — deterministic offline fixtures compare naive behavior with Cairnline and emit JSON + Markdown reports: M1 core 11, M2 gates 4, G3 crash-recovery 3 (`g3-recovery`), G3 security denials 4 (`g3-security`). These are regression fixtures; the real A/B baseline is separately recorded in `evals/reports/g3-real-ab.{json,md}` (long-context + auto-review and large MCP catalog with real provider), with official-price cost in `g3-cost.{json,md}`. One narrow headless mock run showed progressive disclosure reducing resident tools from 27 to 22 and estimated schema tokens from 5583 to 4360.

## Usage

Install the bundle into a DSH profile as `@cairnline/bundle` (repository root). Defaults live in `src/config.js`; override under the `cairnline` row's `config` in your profile patch. Example overrides:

```yaml
- id: cairnline
  config:
    budget:
      defaultLimit: { tokensIn: 100000000, tokensOut: 2000000, toolCalls: 5000, wallMs: 86400000 }
      mode: advisory             # default: record + report only; set enforce to opt into hard caps
      auxiliaryPurposes: ['*']
      auxiliaryShare: 0.2          # aux child sub-limit = 20% of defaultLimit (derived per bucket)
      auxiliaryLimit: null         # optional explicit overrides, merged over the derived sub-limit
      # prices/pricing default to official DeepSeek CNY schedules; override example:
      pricing:
        currency: CNY
        holidays: []                # add YYYY-MM-DD Chinese public holidays for peak/off-peak
    context:
      progressiveTools: true
      coreTools: [read, write, edit, apply_patch, pwsh, glob, grep, todo_write, skill, cairnline_tool_search, cairnline_tool_activate, cairnline_budget]
    policy:
      rules:
        - id: ask-git-push
          tool: pwsh
          decision: ask
          match: { contains: { command: "git push" } }
```

## Known limits / deferred to M2 gates (ADR-0010)

- **M1 is partial / M2 gates**: G1 skill-catalog compaction accepted under A (auto top-k deferred to future); G2 adaptive calibration accepted on mean-absolute-error basis (exact tokenizer and per-call outlier bounds deferred to future). G3 passed: real A/B baseline + official-price monetary cost (`evals/reports/g3-cost.{json,md}`) + crash-consistency recovery 3/3 + security denials 4/4; recovery scope is ledger/session/mission state, not task-engine checkpoints. G4 passed: official pricing + mission parent accounting with `MissionBudgetCoordinator` / `cairnline_mission` / `account.reparented` (48/48 tests). Full Mission Runtime task engine/evaluator and task-level recovery orchestration remain the next M2 body of work. `wallMs` is display-only; `toolCalls` is checked on the next reservation after overrun, not at the exact boundary.
- **Recovery is manual**: editing `budget.limit_changed` via `scripts/budget-admin.mjs` requires unloading Cairnline or stopping DSH first, then reloading/restarting, because a live process keeps ledger state in memory.
- **Tool disclosure is fail-open**: if a tool is not yet observed in either catalog, it stays visible until `tools/change` refreshes the catalog. The default core list is configuration, not an automatic derivation.
- **SSRF**: checks the `web_fetch` tool argument at call time; redirects are followed inside the provider and are not re-validated hop-by-hop; DNS rebinding remains a TOCTOU window.
- **Single package**: the bundle ships as one package with internal modules; splitting into separately published `@cairnline/*` packages is planned once interfaces stabilize.
- **Not a kernel sandbox**: file/network/process confinement beyond the policies above is M2/M3 work (container backend is mandatory at M3).
