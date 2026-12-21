# Roadmap

> **模型自述（外部不信任）**：本页的状态、验收与“已完成/PASS”结论是我（模型）的第一人称自述，不是独立外部审计结论。外部读者不应直接信任这些自述；请以 git 提交、CI 运行日志、可复现命令及原始报告为准。

The authoritative roadmap, with exit criteria for every milestone, is [docs/DESIGN.md §14](docs/DESIGN.md). This file is a quick reference.

| Milestone | Version | Focus | Status |
|---|---|---|---|
| M0 | — | Design frozen, naming checked, governance and ADRs, public repo | ✅ done |
| M1 | `0.1.0-alpha.0` / `0.1.1-alpha.0` | Budget ledger with session-total + aux-child rollup (ADR-0009), CJK-aware estimator with adapters, fail-open progressive tool disclosure, approval memory/grants, SSRF guard, deterministic fixtures | ✅ closed as M1.1 usable (partial scope, ADR-0010). Skill-catalog wiring, exact tokenizer/≤3% acceptance, real vanilla-DSH A/B baseline and cost ledger are formally moved to M2 mandatory gates |
| M2 | `0.2.0-alpha.0` | Mission Runtime, evaluator, crash recovery, structured compaction, real DSH headless kill-recovery smoke | ✅ closed within declared scope — see [docs/m2-acceptance.md](docs/m2-acceptance.md) |
| M3 | `0.3.0-beta` | Durable workflow, lease/fencing task board, worktrees + **mandatory self-contained QEMU microVM container isolation**, merge queue, conflict/HITL, local models, non-DSH adapters | ✅ conditionally closed — external clean-machine/provider validation deferred; see [docs/m3-acceptance.md](docs/m3-acceptance.md) |
| M4 | `0.4.0-alpha.0` / `1.0.0` | Memory service + bundled e5-small neural embeddings + SQLite FTS5, eval regression gate, failure→proposal pipeline, tiered model routing/degradation, memcore bridge, full docs | 🚧 in progress — see [docs/m4-gates.md](docs/m4-gates.md) for delivered slices and remaining gaps |

## How "more powerful" is judged

From M2 onward, every milestone must end with a public, reproducible report comparing vanilla DSH with Cairnline on the same task fixtures: success rate, false-completion rate, crash-recovery rate, human interventions, cost, context tokens, throughput and security denials. M1 closed without that benchmark (only 11 deterministic fixtures plus a narrow headless mock check); closing it is the first M2 gate under ADR-0010.

## Out of scope

Forking the DSH kernel, training/hosting models, a generic container orchestrator, automatic self-modification of policies or skills, exactly-once guarantees for external side effects.
