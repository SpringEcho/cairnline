# Roadmap

The authoritative roadmap, with exit criteria for every milestone, is [docs/DESIGN.md §14](docs/DESIGN.md). This file is a quick reference.

| Milestone | Version | Focus | Status |
|---|---|---|---|
| M0 | — | Design frozen, naming checked, governance and ADRs, public repo | ✅ done |
| M1 | `0.1.0-alpha.0` / `0.1.1-alpha.0` | Budget ledger with session-total + aux-child rollup (ADR-0009), CJK-aware estimator with adapters, fail-open progressive tool disclosure, approval memory/grants, SSRF guard, deterministic fixtures | ◐ partial: alpha.0 shipped; M1.1 hardening (aux rollup + incident fixes); skill-catalog wiring, exact tokenizer ≤3% acceptance and real vanilla-DSH A/B baseline remain open |
| M2 | `0.2.0-alpha` | Close M1 debts (real baseline, skill catalog integration, exact tokenizer), Mission Runtime (durability, evaluator, recovery), mission-level total parent account, structured compaction backend, basic panel | next |
| M3 | `0.3.0-beta` | Durable workflow, lease/fencing task board, worktree + **mandatory container isolation shipped with the install**, merge queue, local embedding + external API, first non-DSH worker adapters | planned |
| M4 | `1.0.0` | Memory service, eval/learning loop, tiered model routing, hardened policy engine, full docs | planned |

## How "more powerful" is judged

Every milestone ends with a public, reproducible report comparing vanilla DSH with Cairnline on the same task fixtures: success rate, false-completion rate, crash-recovery rate, human interventions, cost, context tokens, throughput and security denials. Numbers are not promised in advance; they are measured against a baseline established at the start of M1.

## Out of scope

Forking the DSH kernel, training/hosting models, a generic container orchestrator, automatic self-modification of policies or skills, exactly-once guarantees for external side effects.
