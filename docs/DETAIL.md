# Cairnline (M1 alpha + M1.1 hardening)

Cairnline is the durable mission layer for DeepSeek Harness (DSH). M1 delivers the first working bundle: budget accounting, context-economy helpers, policy guards and a deterministic evaluation harness. Mission Runtime, durable orchestration and container isolation arrive in M2/M3 (see the [design](DESIGN.md) and [ADR-0009](adr/0009-m11-budget-rollup-and-emergency-limits.md)).

**Status: M1 closed as M1.1 usable (0.1.1-alpha.0) — partial scope.** Under [ADR-0010](adr/0010-m1-closure-and-m2-gates.md), the original M1 exit items not met (skill-catalog wiring, exact tokenizer/≤3% acceptance, real vanilla-DSH A/B baseline, cost ledger) are formally moved to **M2 mandatory gates**. The capability list below states what is implemented and verified; "Known limits / M2 gates" lists what is deliberately deferred. Do not read this as G1–G8 acceptance.

## What this alpha includes

- **Budget ledger** — JSONL append-only source of truth with a rebuildable SQLite projection. Every LLM stream reserves budget before dispatch and settles against provider usage; tool calls are counted after completion.
  - **Session total (parent) + auxiliary child**: conversation calls use `session:<id>`; auxiliary calls such as `auto-review` and `session-title` use `session:<id>:aux`. The parent's limit covers the whole subtree (`own + aux + any descendants`); the aux child has its own sub-limit, default **20%** of the default session limits (`budget.auxiliaryShare = 0.2`; override per bucket with `budget.auxiliaryLimit`). Historical aux accounts without a stored `parentId` infer the parent from the `:aux` suffix and are also rolled up (no ledger rewrite).
  - **Default `budget.mode: advisory` (ADR-0011)**: every LLM stream is still reserved/settled and recorded, and `cairnline_budget` reports limits/pressure, but limits never block the stream. Set `budget.mode: enforce` to opt into hard caps; only then does `CAIRNLINE_BUDGET_EXHAUSTED` fail closed at the LLM seam (`llm/stream`). Tool calls are never denied for budget reasons in either mode, so the agent can still inspect the ledger and repair its workspace. In enforce mode raise limits with `node scripts/budget-admin.mjs raise --session <id> --tokens-in <n>` while Cairnline is unloaded, then reload/restart DSH.
  - **Defaults (M1.1 emergency values, not benchmarked)**: `tokensIn` 100,000,000, `tokensOut` 2,000,000, `costMicros` 50,000,000, `toolCalls` 5,000, `wallMs` 86,400,000. Aux defaults: 20,000,000 / 400,000 / 10,000,000 / 1,000.
  - **What is actually enforced today**: `tokensIn`, `tokensOut`, and `toolCalls` (via the next reservation after the count exceeds its limit). `costMicros` is enforced only when a per-route price table is configured (default `prices: {}` means cost is always 0). `wallMs` is computed and shown but is **not** a hard gate in M1.1.
- **CJK-aware token accounting** — a built-in *estimator* that charges CJK code points ~1 token each instead of DSH's fixed 4-chars/token heuristic, counts tool schemas and system prompt, and accepts per-route tokenizer adapters plus a usage calibrator. **No exact tokenizer ships in the box.** M2 adds `AdaptiveCalibration` (ADR-0012): per `purpose|route` rolling median of `actual/raw` ratios (window 40, minSamples 3, clamp 0.5–2.0), persisted as numbers only at `$DSH_HOME/cairnline/token-calibration.json`, applied to the reserved prompt estimate. Online replay on live usage (2026-12-20): conversation mean abs error 5.06% → **0.77%** (max per-call 9.33% still >3%), auto-review 11.91% → **1.92%** (max 3.53%); session-title sample too small. Mean-error target met; max-per-call target and exact tokenizer remain open for review (G2).
- **Progressive tool disclosure** — core tools stay visible; other tools are hidden per agent via DSH's scoped `tools.restrict({ deny })`. The deny-list is built from the cumulative union of the host catalog and the agent-scoped catalog (built-ins may be absent from the host view), refreshed on `tools/change`, and fails open when the catalog is incomplete: it never hides a tool it has not observed. `cua_run_code` is part of the default core set. The model can call `cairnline_tool_search` with an intent and `cairnline_tool_activate` with the names it needs.
- **Policy engine + approval memory** — declarative `allow` / `ask` / `deny` rules over tool names and arguments. Once a human approves an `ask` via DSH's normal approval flow, Cairnline remembers a scoped grant (session + exact argument digest, TTL and use count); grants are persisted, consumed and revocable. Deny rules cannot be granted away.
- **SSRF guard** — blocks `web_fetch` to loopback, private, link-local, carrier-grade NAT, documentation, benchmark, multicast and reserved ranges, cloud metadata endpoints, local/internal hostnames, non-HTTP(S) schemes, and IPv4-embedded IPv6 transition forms. Optional DNS resolution checks every returned address.
- **Status tool** — `cairnline_budget` returns the session-total ledger summary (own + auxiliary), the direct conversation spend (`own tokensIn`), and the auxiliary child summary when it exists.
- **Evaluation harness** — 11 deterministic offline fixtures compare naive behavior with Cairnline and emit JSON + Markdown reports. These are regression fixtures, **not** an A/B benchmark against vanilla DSH. One narrow headless mock run showed progressive disclosure reducing resident tools from 27 to 22 and estimated schema tokens from 5583 to 4360.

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
      prices:
        "deepseek-official/deepseek-flash": { inputPerMTok: 0.10, outputPerMTok: 0.30 }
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

- **M1 is partial**: skill-catalog compaction is now wired in M2 via a prepended `agent/pre-step` listener (`src/context/skill-catalog.js`): new catalog messages keep all skill names and full source entries for digest/loading, while the model-visible text uses short descriptions (`skillCatalogMaxDescriptionLength: 96`). Local isolated-DSH evidence: seeded skills catalog 1150 → 396 estimated tokens (−65.6%), and on-demand `skill` loading still returns the full body. G1 awaits review of the "top-k" wording. G2 adaptive calibration meets the mean-error target on conversation/auto-review in online replay but not the max-per-call target for outliers, and no exact tokenizer ships yet. Real-agent A/B benchmarks against vanilla DSH are not included yet.
- **Budget scope is per session, not per mission**: mission-level parent account, evaluation sub-account and independent evaluator models (ADR-0005) arrive with Mission Runtime in M2. `costMicros` is nominal unless prices are configured; `wallMs` is display-only in M1.1; `toolCalls` is checked on the next reservation after overrun, not at the exact boundary.
- **Recovery is manual**: editing `budget.limit_changed` via `scripts/budget-admin.mjs` requires unloading Cairnline or stopping DSH first, then reloading/restarting, because a live process keeps ledger state in memory.
- **Tool disclosure is fail-open**: if a tool is not yet observed in either catalog, it stays visible until `tools/change` refreshes the catalog. The default core list is configuration, not an automatic derivation.
- **SSRF**: checks the `web_fetch` tool argument at call time; redirects are followed inside the provider and are not re-validated hop-by-hop; DNS rebinding remains a TOCTOU window.
- **Single package**: the bundle ships as one package with internal modules; splitting into separately published `@cairnline/*` packages is planned once interfaces stabilize.
- **Not a kernel sandbox**: file/network/process confinement beyond the policies above is M2/M3 work (container backend is mandatory at M3).
