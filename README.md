# Cairnline

**A durable mission runtime for DeepSeek Harness (DSH) — and beyond.**

> Status: **M3 in progress — `0.3.0-alpha.0`** (M2 exit criteria met within declared scope at `0.2.0-alpha.0`; see [docs/m2-acceptance.md](docs/m2-acceptance.md) and [docs/m3-gates.md](docs/m3-gates.md)). The installable DSH bundle ships the budget ledger with session-total + aux-child rollup ([ADR-0009](docs/adr/0009-m11-budget-rollup-and-emergency-limits.md)), CJK-aware token accounting with adaptive calibration, official DeepSeek peak/off-peak pricing in CNY, fail-open progressive tool/skill disclosure, policy grants, SSRF guard and a deterministic regression harness. **M2 gates G1–G4 are passed within their documented scopes** (ADR-0013/0014/0015). **Mission Runtime slices (ADR-0016–0030):** `MissionRuntime`, `EffectLedger`, `MissionDriver`, `ArtifactStore` + structured Handoff, DSH subagent adapters, workspaceCommit git verification + ArtifactStore GC, automatic tool→effect interceptor, plugin-level `MissionRuntime` + `cairnline_workflow` + live `tools/execute` wiring, opt-in 85/15 role budgets, budget-exhaustion auto-blocking, MissionSupervisor ticks, opt-in workflow action ACL, evaluator read-only tool isolation (role-based deny set hiding write/edit/apply_patch/pwsh/bash/cua_run_code/cairnline_mission from evaluation-bound sessions, refreshed immediately on bind; all opt-in), **ArtifactStore pinning with pin-aware GC** (persistent pins protect live evidence from age/quota GC and non-forced delete; quota still counts pinned bytes), a **structured compaction digest backend** (deterministic, token-budgeted summary with machine-derived facts, evidence refs and verbatim tail), and a **basic read-only dashboard** (localhost HTML/JSON + CLI `scripts/dashboard.mjs`). Validated with fake hosts plus a real DSH 0.3.0-rc.2 headless host strong-kill recovery smoke (`scripts/m2-recovery-smoke.mjs`: real host, local bundle and real tool execution with a deterministic loopback provider; not a real API provider). M2 acceptance report: [docs/m2-acceptance.md](docs/m2-acceptance.md). ACP/CLI/container adapters, merge queue, containers, wiring the compaction digest into the DSH CompactionEngine seam and the dashboard into a DSH Web slot remain M3/later. M3 first slice ADR-0032 adds bounded-concurrency `MissionDriver.runParallel` (deps-gated ready tasks, per-task sessions, epoch retries, maxSteps). Current status: [docs/m3-gates.md](docs/m3-gates.md). G1–G8 are not yet achieved.

[中文 README](README.zh.md) · [Design document](docs/DESIGN.md) (Chinese; English translation planned for M2) · [ADRs](docs/adr/README.md) · [Roadmap](ROADMAP.md)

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

## Try the M1 alpha

Requirements: DSH 0.3.x (verified against `0.3.0-rc.2`) and Node `>=24.22.3`. The bundle has **zero runtime dependencies** beyond Node built-ins and is a single package (`@cairnline/bundle`).

```powershell
git clone https://github.com/SpringEcho/cairnline.git
dsh plugin --profile web add .\cairnline
```

Prefer an isolated profile while evaluating? Create one with `dsh --profile smoke --from-default-profile headless`, install into it, and run `node scripts/eval.mjs` / `node --test` in the checkout. Configuration defaults live in [`src/config.js`](src/config.js); override them under the `cairnline` row in your profile patch (see [`docs/DETAIL.md`](docs/DETAIL.md) and [`cordis.patch.yml`](cordis.patch.yml)).

What M1 / M1.1 actually does (verified by tests and the offline fixtures; not a claim that G1–G8 are met):

- **Budget ledger** — JSONL event log + SQLite projection; every LLM stream reserves before dispatch and settles against reported usage. **Default `budget.mode: advisory`: the ledger records and reports limits/pressure but never blocks the model stream.** Set `budget.mode: enforce` to opt into hard caps; then the conversation account `session:<id>` is the total envelope and auxiliary calls (`auto-review`, `session-title`, …) use a child account `session:<id>:aux` with a default sub-limit of 20% that rolls up into the total. Hard caps (enforce mode only) fail closed only at the LLM seam; recovery is manual via `scripts/budget-admin.mjs` then reload. Defaults: `tokensIn 100M / tokensOut 2M` (emergency values). Default official DeepSeek CNY price table (peak/off-peak, cache hit/miss, output; `budget.pricing.holidays` configurable) prices `costMicros` in micro-CNY for `deepseek-official/deepseek-flash` and `deepseek-v4-pro`; unknown routes remain unpriced/0. `wallMs` is display-only (from account creation), never a hard reservation gate. `MissionBudgetCoordinator` persists session→mission bindings; `cairnline_mission` (`create`/`bind`/`limits`/`status`) or `options.missionId` places `session:<id>` under `mission:<id>:total` (existing sessions are reparented via audited `account.reparented`), so execution, evaluation and aux roll up into one mission envelope. Tools: `cairnline_budget`, `cairnline_mission`.
- **CJK-aware token accounting** — a built-in *estimator* (~1 token/CJK char, ~4 chars/token elsewhere) plus pluggable tokenizer adapters and provider-usage calibration. **No exact tokenizer ships in the box.** M2 adaptive calibration (ADR-0012) learns per `purpose|route` ratios from provider usage and applies the rolling median before reservation: strict online replay on live usage gave conversation mean abs error 5.06% → **0.77%** and auto-review 11.91% → **1.92%** (mean ≤3% target met), while max per-call outliers (9.33% / 3.53%) and exact tokenizer remain open under G2 review.
- **Progressive tool and skill disclosure** — core tools stay visible; other observed tools are hidden via a fail-open deny-list (host ∪ agent-scoped catalog, refreshed on `tools/change`) after the live hot-reload incident where an allow-list from an incomplete catalog cut 115 tools to 4. Hidden tools are found with `cairnline_tool_search` and enabled with `cairnline_tool_activate`. In an isolated headless profile this cut resident tools from 27 to 22 and estimated schema tokens from 5583 to 4360 — a narrow check, not a broad benchmark. Skill-catalog messages are compacted in a prepended `agent/pre-step` listener (`src/context/skill-catalog.js`, names + 96-char descriptions; full source entries and on-demand `skill` loading unchanged); seeded isolated-DSH catalog 1150 → 396 estimated tokens (−65.6%) with on-demand body load verified.
- **Policy engine + approval memory** — `allow` / `ask` / `deny` rules over tool names and arguments; an `allowed-once` approval becomes a persisted grant scoped to session + exact argument digest with TTL and use count; grants can be revoked; `deny` cannot be granted away.
- **SSRF guard** — blocks private, loopback, link-local, metadata and reserved targets (IPv4, IPv6, numeric forms, transition forms, local/internal hostnames, non-HTTP schemes), with optional DNS resolution of every address.

Known limits of the alpha are listed in [`docs/DETAIL.md`](docs/DETAIL.md): M1 is closed as **M1.1 usable (partial scope)** under ADR-0010; G1 compact catalog accepted (auto top-k future); G2 adaptive calibration mean error target met (exact tokenizer future); G3 real baseline, monetary cost, crash-consistency recovery 3/3 and security denials 4/4 recorded; G4 official pricing and mission-parent accounting implemented; Mission Runtime slices implement the state machine, EffectLedger, MissionDriver, ArtifactStore + structured Handoff, DSH subagent adapters, workspaceCommit git verification, explicit GC, automatic tool→effect interceptor, plugin workflow wiring, opt-in 85/15 role budgets, budget-denial auto-blocking, MissionSupervisor ticks, opt-in workflow action ACL (config-level trust, not real user auth) evaluator read-only tool isolation (DSH visible-tool deny-list, not an OS/container sandbox) ArtifactStore pinning (explicit pin/unpin with expiry; no automatic pin wiring from live mission refs yet), a structured compaction digest library (not yet registered as the DSH CompactionEngine seam) and a standalone local read-only dashboard (not yet a DSH Web client slot). Live DSH host end-to-end with a real provider, ACP/CLI/container adapters, auto top-up/retry policy, reference-pinned/automatic GC, merge queue and containers remain future work; budgets are advisory by default and `wallMs` is never a hard gate; redirect hops are not re-validated.

## Roadmap

| Milestone | Focus | Status |
|---|---|---|
| **M0** | Design freeze, naming, governance, public repo | ✅ done (this commit) |
| **M1** `0.1.0-alpha` / `0.1.1-alpha.0` | Budget ledger, CJK-aware estimator, fail-open progressive tool disclosure, approval memory, SSRF guard, deterministic fixtures; M1.1 adds aux-child rollup under session total + live incident fixes | ✅ closed as M1.1 usable (partial scope, ADR-0010); skill-catalog wiring, exact tokenizer, real A/B baseline and cost ledger moved to M2 gates |
| **M2** `0.2.0-alpha` | Mission Runtime, evaluator, crash recovery, structured compaction | planned |
| **M3** `0.3.0-beta` | Durable workflow, leases/fencing, worktree + **mandatory container** isolation, merge queue, first non-DSH worker adapters | planned |
| **M4** `1.0.0` | Memory service, eval/learning loop, model routing, hardened policy engine | planned |

See [docs/DESIGN.md](docs/DESIGN.md) for the full architecture, data model, flows, threat model, milestones and exit criteria.

## Contributing

Contributions are welcome now that M1 has opened the code base. Read [CONTRIBUTING.md](CONTRIBUTING.md), [GOVERNANCE.md](GOVERNANCE.md) and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md). Commits require DCO sign-off (`git commit -s`). Security reports go through [SECURITY.md](SECURITY.md) only — never a public issue.

## License & acknowledgements

Cairnline is released under the [MIT License](LICENSE).

It builds on [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (`@deepseek-ai/dsh`), also MIT-licensed, Copyright (c) 2026 DeepSeek. Cairnline is not affiliated with or endorsed by DeepSeek.
