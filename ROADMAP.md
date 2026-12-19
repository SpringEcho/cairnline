# Roadmap

The authoritative roadmap, with exit criteria for every milestone, is [docs/DESIGN.md §14](docs/DESIGN.md). This file is a quick reference.

| Milestone | Version | Focus | Status |
|---|---|---|---|
| M0 | — | Design frozen, naming checked, governance and ADRs, public repo | ✅ done |
| M1 | `0.1.0-alpha.0` / `0.1.1-alpha.0` | Budget ledger with session-total + aux-child rollup (ADR-0009), CJK-aware estimator with adapters, fail-open progressive tool disclosure, approval memory/grants, SSRF guard, deterministic fixtures | ✅ closed as M1.1 usable (partial scope, ADR-0010). Skill-catalog wiring, exact tokenizer/≤3% acceptance, real vanilla-DSH A/B baseline and cost ledger are formally moved to M2 mandatory gates |
| M2 | `0.2.0-alpha` | **First close the ADR-0010 gates**: skill catalog integration, exact tokenizer + error acceptance, real vanilla-DSH A/B (incl. ≥400k-token long session + auto-review and large MCP tool catalog), real cost ledger + `mission:<id>:total` parent. Then Mission Runtime (durability, evaluator, recovery), structured compaction backend, basic panel | in progress — deterministic M2 regression suite, estimator-error measurement and isolated mock A/B harness added; **no gate passed yet**; live status: [docs/m2-gates.md](docs/m2-gates.md) |
| M3 | `0.3.0-beta` | Durable workflow, lease/fencing task board, worktree + **mandatory container isolation shipped with the install**, merge queue, local embedding + external API, first non-DSH worker adapters | planned |
| M4 | `1.0.0` | Memory service, eval/learning loop, tiered model routing, hardened policy engine, full docs | planned |

## How "more powerful" is judged

From M2 onward, every milestone must end with a public, reproducible report comparing vanilla DSH with Cairnline on the same task fixtures: success rate, false-completion rate, crash-recovery rate, human interventions, cost, context tokens, throughput and security denials. M1 closed without that benchmark (only 11 deterministic fixtures plus a narrow headless mock check); closing it is the first M2 gate under ADR-0010.

## Out of scope

Forking the DSH kernel, training/hosting models, a generic container orchestrator, automatic self-modification of policies or skills, exactly-once guarantees for external side effects.
