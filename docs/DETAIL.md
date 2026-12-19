# Cairnline (M1 alpha)

Cairnline is the durable mission layer for DeepSeek Harness (DSH). M1 delivers the first working bundle: budget accounting, context-economy helpers, policy guards and an evaluation harness. Mission Runtime, durable orchestration and container isolation arrive in M2/M3 (see the [design](../docs/DESIGN.md) — note paths are resolved in the repository, not on this detail page).

## What this alpha includes

- **Budget ledger** — JSONL append-only source of truth with a rebuildable SQLite projection. Every LLM stream reserves budget before dispatch and settles against provider usage; tool calls are counted after completion. Hard caps fail closed with `CAIRNLINE_BUDGET_EXHAUSTED`; soft thresholds are reported. Prices are configured per route in USD per million tokens (micro-USD accounting).
- **CJK-aware token accounting** — a built-in estimator that charges CJK code points ~1 token each instead of DSH's fixed 4-chars/token heuristic, counts tool schemas and system prompt, and accepts exact per-route tokenizer adapters. Provider usage is recorded for calibration.
- **Progressive tool disclosure** — core tools stay visible; other tools are hidden per agent via DSH's scoped `tools.restrict()`. The model can call `cairnline_tool_search` with an intent and `cairnline_tool_activate` with the names it needs. This directly reduces resident tool schema tokens in profiles with large MCP catalogs.
- **Policy engine + approval memory** — declarative `allow` / `ask` / `deny` rules over tool names and arguments. Once a human approves an `ask` via DSH's normal approval flow, Cairnline remembers a scoped grant (session + exact argument digest, TTL and use count); grants are persisted, consumed and revocable. Deny rules cannot be granted away.
- **SSRF guard** — blocks `web_fetch` to loopback, private, link-local, carrier-grade NAT, documentation, benchmark, multicast and reserved ranges, cloud metadata endpoints, local/internal hostnames, non-HTTP(S) schemes, and IPv4-embedded IPv6 transition forms. Optional DNS resolution checks every returned address.
- **Status tool** — `cairnline_budget` returns the current session's ledger summary.
- **Evaluation harness** — deterministic offline fixtures compare naive behavior with Cairnline and emit JSON + Markdown reports. In an isolated DSH 0.3.0-rc.2 headless profile with a loopback mock LLM, progressive disclosure reduced resident tools from 27 to 22 and estimated schema tokens from 5583 to 4360 on the same request.

## Usage

Install the bundle into a DSH profile as `@cairnline/bundle` (repository root). Defaults live in `src/config.js`; override under the `cairnline` row's `config` in your profile patch. Example overrides:

```yaml
- id: cairnline
  config:
    budget:
      defaultLimit: { tokensIn: 2000000, tokensOut: 500000, toolCalls: 2000, wallMs: 43200000 }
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

## Known limits in M1

- Skill catalog compaction is shipped as pure helpers (`compactSkillCatalog`, `selectSkills`, `renderCompactSkillIndex`) but is not yet wired to replace DSH's built-in skill catalog; the upstream skill tool has no swap seam in 0.3.0-rc.2.
- SSRF checks the `web_fetch` tool argument at call time. Redirects are followed inside the provider and are not re-validated hop-by-hop in M1; DNS rebinding remains a TOCTOU window.
- Budget accounts are per session (or a shared account for host-level calls). Mission/evaluation sub-accounts and independent evaluator models are specified (ADR-0005) but arrive with Mission Runtime in M2.
- The bundle ships as one package with internal modules; splitting into separately published `@cairnline/*` packages is planned once the interfaces stabilize.
- Real-agent trajectory benchmarks against vanilla DSH are not included yet; M1 reports are deterministic core fixtures.
- Not a kernel sandbox: file/network/process confinement beyond the policies above is M2/M3 work (container backend is mandatory at M3).
