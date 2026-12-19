# Cairnline

**A durable mission runtime for DeepSeek Harness (DSH) — and beyond.**

> Status: **M0 — design frozen.** This repository currently contains the design, governance and decision records only. No installable code yet; implementation starts at M1 (`0.1.0-alpha`).

[中文 README](README.zh.md) · [Design document](docs/DESIGN.md) (Chinese; English translation planned for M1) · [ADRs](docs/adr/README.md) · [Roadmap](ROADMAP.md)

---

## Why

DSH is a clean, extensible agent kernel: a Cordis plugin tree, an event-sourced session log, a gated tool pipeline, and replaceable capability seams for sandbox, approvals, models and files. But today it is a **turn-level harness**:

- goals, workflows, background jobs and workspace diffs do not survive the process;
- completion is self-reported, with no independent evaluator and no budget ledger;
- context is managed by lossy summarization and a heuristic token estimate;
- parallel agents share a filesystem with advisory-only write scopes and no merge queue;
- safety ends at file writes: network, processes and credentials are not governed;
- there is no trajectory-level evaluation loop that turns failures into better skills or policies.

Cairnline is a **Harness+ overlay**: a set of DSH bundles/plugins that adds the missing task layer without forking or patching the DSH core.

> Cairnline is an independent community project, not affiliated with or endorsed by DeepSeek. DSH is MIT-licensed; see [LICENSE](LICENSE) and the acknowledgements below.

## What we are building

1. **Mission Runtime** — durable, resumable, budgeted long-running work; completion certified by an independent evaluator with evidence, not by the model's own claim.
2. **Durable Orchestration** — checkpointed workflows, a task board with leases and fencing tokens, per-worker isolated workspaces and a serialized merge queue.
3. **Context & Memory** — exact per-route token accounting, a budgeted context compiler, progressive disclosure of tools and skills, structured compaction checkpoints, and layered memory with hybrid retrieval.
4. **Policy & Security** — a declarative policy engine, scoped and revocable approvals, credential brokering, SSRF and egress guards, capability attenuation for delegated workers, container-grade isolation shipped with the install.
5. **Eval & Learning** — reproducible task fixtures and metrics, A/B comparison against vanilla DSH, and a reviewed path from failure → eval case → skill/policy proposal.

### Design principles

- **Durable by default** — state is written before side effects; acknowledged events survive crashes.
- **Measured before powerful** — a capability ships with metrics or it does not ship.
- **Policy over prompts** — executable rules belong in a policy engine, not in a growing system prompt.
- **Evidence-based completion** — done means verified.
- **Replace providers, don't fork** — extend through DSH seams from a downstream bundle.
- **Context economy** — retrieve and load on demand; resident context is a budget.

## Shape of the system

```
L2  Experience     Web panels (missions, budgets, evidence, grants, memory) · CLI
L1  Cairnline      Mission Runtime · Orchestrator · Context & Memory
  (DSH plugins)    Policy & Security · Eval & Observability · Store
L0  DSH kernel     Cordis · Session log · AgentLoop · Tools pipeline
  (unchanged)      ctx.llm ctx.tools ctx.fs ctx.shell ctx.sandbox ctx.approval
                   ctx.goals ctx.subagents ctx.jobs ctx.compaction ctx.tokenMeter …
```

Planned packages under the `@cairnline/*` npm scope (to be registered at first publish): `core`, `store`, `budget`, `context`, `policy`, `eval`, `mission`, `orchestrator`, `workers`, `memory`, `ui`, `bundle`.

## Key decisions already made

| Topic | Decision | Record |
|---|---|---|
| Name | Cairnline (`cairn` waypoint + `line` route) | [ADR-0001](docs/adr/0001-adopt-design-and-name.md) |
| Local storage | JSONL event log as source of truth + SQLite derived projection | [ADR-0002](docs/adr/0002-local-storage.md) |
| Vector retrieval | Bundled offline small multilingual embedding model by default + external API adapter | [ADR-0003](docs/adr/0003-embeddings.md) |
| Isolation | Container backend is **mandatory at M3**; strong isolation assets ship inside the installed folder | [ADR-0004](docs/adr/0004-container-isolation.md) |
| Evaluator & budgets | Evaluator model separate by default (manual unified mode allowed); execution/evaluation sub-accounts inside the mission budget | [ADR-0005](docs/adr/0005-evaluator-and-budget.md) |
| Workers | First-class support for non-DSH agent backends via a `WorkerAdapter` abstraction | [ADR-0006](docs/adr/0006-heterogeneous-workers.md) |
| Workflow engine | Minimal self-owned durable state machine | [ADR-0007](docs/adr/0007-workflow-engine.md) |
| Capabilities | Declared capabilities with strict attenuation on delegation | [ADR-0008](docs/adr/0008-capability-manifest.md) |

## Roadmap

| Milestone | Focus | Status |
|---|---|---|
| **M0** | Design freeze, naming, governance, public repo | ✅ done (this commit) |
| **M1** `0.1.0-alpha` | Budget ledger, exact token accounting, progressive tool/skill disclosure, approval memory, SSRF guard, minimal eval harness | next |
| **M2** `0.2.0-alpha` | Mission Runtime, evaluator, crash recovery, structured compaction | planned |
| **M3** `0.3.0-beta` | Durable workflow, leases/fencing, worktree + **mandatory container** isolation, merge queue, first non-DSH worker adapters | planned |
| **M4** `1.0.0` | Memory service, eval/learning loop, model routing, hardened policy engine | planned |

See [docs/DESIGN.md](docs/DESIGN.md) for the full architecture, data model, flows, threat model, milestones and exit criteria.

## Contributing

Contributions are welcome once M1 opens the code base. Read [CONTRIBUTING.md](CONTRIBUTING.md), [GOVERNANCE.md](GOVERNANCE.md) and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md). Commits require DCO sign-off (`git commit -s`). Security reports go through [SECURITY.md](SECURITY.md) only — never a public issue.

## License & acknowledgements

Cairnline is released under the [MIT License](LICENSE).

It builds on [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (`@deepseek-ai/dsh`), also MIT-licensed, Copyright (c) 2026 DeepSeek. Cairnline is not affiliated with or endorsed by DeepSeek.
