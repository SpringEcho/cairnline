# Cairnline

> [中文](README.zh.md) | English

**A durable mission runtime for DeepSeek Harness (DSH) — and beyond.**

Current release: `0.4.0-alpha.0` (M4 in progress). M2 is closed at `0.2.0-alpha.0`; M3 is closed at `0.3.0-beta`. See [docs/m2-acceptance.md](docs/m2-acceptance.en.md), [docs/m3-acceptance.md](docs/m3-acceptance.en.md), [docs/m4-gates.md](docs/m4-gates.en.md).

[中文 README](README.zh.md) · [Quickstart](docs/QUICKSTART.md) · [Design document](docs/DESIGN.en.md) · [ADRs](docs/adr/README.en.md) · [Roadmap](ROADMAP.md) · [Detailed implementation notes](docs/DETAIL.md)

---

## Why

DSH is a clean, extensible agent kernel: a Cordis plugin tree, an event-sourced session log, a gated tool pipeline, and replaceable capability seams for sandbox, approvals, models and files. It is a turn-level harness:

- goals, workflows, background jobs and workspace diffs do not survive the process;
- completion is self-reported, without an independent evaluator or budget ledger;
- context is managed by lossy summarization and heuristic token estimates;
- parallel agents share a filesystem with advisory-only write scopes and no merge queue;
- safety ends at file writes: network, processes and credentials are not governed;
- there is no trajectory-level evaluation loop that turns failures into better skills or policies.

Cairnline is a **Harness+ overlay**: DSH bundles/plugins that add the missing task layer without forking or patching the DSH core.

Cairnline is an independent community project, not affiliated with or endorsed by DeepSeek. DSH is MIT-licensed; see [LICENSE](LICENSE).

## What Cairnline provides

1. **Mission Runtime** — durable, resumable, budgeted long-running work; completion certified by an independent evaluator with evidence, not by the model's own claim.
2. **Durable Orchestration** — checkpointed workflows, a task board with leases and fencing tokens, per-worker isolated workspaces, a serialized merge queue, conflict missions and HITL dashboard/notifier.
3. **Container Isolation** — a self-contained QEMU microVM backend (QEMU TCG + Alpine minirootfs, offline runtime bundle, no Docker/WSL/admin required), default container isolation config with explicit blocked state, plus workflow/CLI workers.
4. **Context & Memory** — CJK-aware token accounting and calibration, progressive tool/skill disclosure, structured compaction, and a MemoryService with bundled multilingual-e5-small INT8 ONNX embeddings (384-d), SQLite FTS5 hybrid recall, secret rejection, dedupe, topic conflicts and audited deletion.
5. **Policy & Security** — declarative policy engine, scoped/revocable grants, SSRF guard, read-only evaluator isolation, CLI environment allowlist, dataDir instance lock.
6. **Models & Learning** — local llama.cpp model runtime, ModelRouter and TieredModelRouter (strong/standard/cheap) with budget-aware degradation, OpenAI-compatible HTTP client, failure→proposal pipeline (human review, never auto-applied), eval regression gate and memcore read-only bridge.

### Design principles

- **Durable by default** — state is written before side effects; acknowledged events survive crashes.
- **Measured before powerful** — capabilities ship with tests, evals and reproducible evidence.
- **Policy over prompts** — executable rules belong in a policy engine, not a growing system prompt.
- **Evidence-based completion** — done means verified.
- **Replace providers, don't fork** — extend through DSH seams from a downstream bundle.
- **Context economy** — retrieve and load on demand; resident context is a budget.

## Shape of the system

```
L2  Experience     Dashboard · CLI · tools
L1  Cairnline      Mission Runtime · Orchestrator · Memory · Learning
  (DSH plugins)    Policy & Security · Eval · Model routing
L0  DSH kernel     Cordis · Session log · AgentLoop · Tools pipeline
  (unchanged)      ctx.llm ctx.tools ctx.fs ctx.shell ctx.sandbox ctx.approval
                   ctx.goals ctx.subagents ctx.jobs ctx.compaction ctx.tokenMeter …
```

## Installation

Requirements: DSH `0.3.x` (verified against `0.3.0-rc.2`) and Node `>=24.22.3`.

```powershell
git clone https://github.com/SpringEcho/cairnline.git
cd cairnline
npm ci
dsh plugin --profile web add .
```

`npm ci` installs the ONNX embedding runtime (`onnxruntime-node@1.31.1`) and tokenizer (`@huggingface/tokenizers@0.2.0`).

Runtime assets are installed separately into Cairnline's runtime directories:

```powershell
# QEMU microVM container runtime (QEMU 11.2 + Alpine 3.25 minirootfs, SHA-256 pinned)
npm run provision:qemu-runtime
# Or install from an offline release zip
node scripts/install-qemu-runtime.mjs --zip <cairnline-qemu-runtime.zip> --target "$env:DSH_HOME\cairnline\runtime\qemu-container"

# Bundled local neural embedding model (multilingual-e5-small MIT INT8 ONNX, 384-d)
npm run provision:embedding-model

# Optional local llama.cpp generation model (TinyStories-260K)
npm run provision:local-model
```

Default runtime paths are under `$DSH_HOME/cairnline/runtime/` (default `$DSH_HOME/cairnline/runtime`). Override with `mission.isolation.runtimeDir`, `memory.embedding.runtimeDir`, `mission.localModel.runtimeDir`, or `CAIRNLINE_QEMU_RUNTIME_DIR` / `CAIRNLINE_EMBEDDING_MODEL_DIR` / `CAIRNLINE_LOCAL_MODEL_DIR`.

If the QEMU runtime is absent or its manifest verification fails, container isolation reports an explicit blocked state (`QEMU_RUNTIME_UNAVAILABLE` / `QEMU_BUNDLE_INVALID`) instead of silently falling back to worktree execution.

Configuration defaults live in [`src/config.js`](src/config.js); override them in the `cairnline` row of the profile patch (see [`docs/DETAIL.md`](docs/DETAIL.md) and [`cordis.patch.yml`](cordis.patch.yml)).

## Current capabilities

### M1 / M2 (closed)

- Budget ledger (session total + aux child rollup), CJK-aware estimator + adaptive calibration, official CNY price table, opt-in hard caps.
- Progressive tool/skill disclosure, policy engine + approval grants, SSRF guard.
- MissionRuntime (event-sourced JSONL + SQLite projection), EffectLedger, MissionDriver, ArtifactStore + Handoff, DSH adapters, workspace verification/GC, plugin workflow tools, role budgets, supervisor ticks, workflow action ACL, evaluator tool isolation, artifact pins, structured compaction, read-only dashboard.
- Real DSH headless host kill-recovery smoke (deterministic loopback provider).

### M3 `0.3.0-beta` (closed)

- Parallel DAG `MissionDriver.runParallel` with bounded concurrency, dependencies and epoch fencing.
- `WorktreeManager` + persistent `MergeQueue` with cross-process lock/reload, conflict escalations, conflict mission dispatch/drive, HITL dashboard (token/Origin protected resolve) and JSONL/webhook notifiers.
- `CliWorkerAdapter` (env allowlist, secret filtering), `ContainerWorkerAdapter` (pinned image, non-root, cap-drop, extraArgs allowlist), `QemuContainerWorkerAdapter` and `QemuWorktreeWorkerAdapter`.
- QEMU microVM container backend: offline bundle, release zip, worktree snapshot/sync-back, and a 4-worker container parallel repair acceptance (PASS 8/8) with conflict resolution and untouched primary worktree.
- Local llama.cpp runtime + TinyStories-260K GGUF, HTTP model client, conflict mission real driver, dataDir single-writer instance lock, restart/resume acceptance (PASS 10/10).
- Default container isolation config (`mission.isolation.mode=container`), offline runtime installer, clean-room offline install acceptance (PASS 6/6).

### M4 `0.4.0-alpha.0` (in progress)

- **MemoryService**: remember/recall/forget/consolidate/review/export/status; scope/kind/refs/source/confidence/importance/topic/TTL; secret rejection with content-free audit; exact/near dedupe; topic conflicts; global pending-review gate.
- **Neural local embeddings**: bundled multilingual-e5-small (MIT, INT8 ONNX, 384-d) via onnxruntime-node; E5 query/passage prefixes; masked mean pooling + L2 normalize; real CPU smoke PASS 6/6 (Chinese query semantic recall).
- **SQLite FTS5**: WAL FTS5 memory index with transactional sync, BM25 + scope filtering, hybrid recall (`fts` component), durable reopen.
- **Failure → proposal**: `ProposalPipeline`, failure taxonomy, draft proposals (eval-case/skill-draft/policy-rule/context-adjustment) with evidence/version; human accept/reject; `applied:false`; MissionDriver auto-captures worker/evaluator failures.
- **Eval regression gate**: baseline-vs-current thresholds, fail-closed on insufficient samples/comparable metrics, CLI + CI baseline self-check, partial baseline report.
- **Tiered model routing**: `TieredModelRouter` strong/standard/cheap, budget-aware degradation, explicit hard-cap blocks and tried trace.
- **memcore bridge**: read-only approved JSONL export and optional read-only CLI recall; no writes to memcore.
- **Tools**: `cairnline_memory`, `cairnline_proposals` (own-tool exposure integration).
- **External providers**: real DeepSeek chat (`https://api.deepseek.com`, `deepseek-flash` response) and Aliyun Bailian `text-embedding-v3` (1024-d) smoke PASS 2/2 via environment credentials.

M4 `1.0.0` is not yet released. Remaining scope: full target-metric baselines (provider cost/latency/retries/human interventions, vanilla DSH vs Cairnline A/B), review UI and accepted-proposal PR/eval/skill automation, sqlite-vec persistent vectors, complete policy/compatibility/security-advisory documentation, and external contributors.

## Tests and acceptance

```powershell
npm run check        # static module/manifest/bundle checks
npm test             # node --test
npm run eval         # deterministic eval suite
npm run smoke:qemu-parallel-repair
npm run smoke:restart
npm run smoke:neural-embedding
```

Acceptance reports are under `evals/reports/`; M3/M4 status and evidence are tracked in `docs/m3-acceptance.md`, `docs/m4-gates.md` and `docs/DETAIL.md`.

## Key decisions

| Topic | Decision | Record |
|---|---|---|
| Name | Cairnline (`cairn` waypoint + `line` route) | [ADR-0001](docs/adr/0001-adopt-design-and-name.en.md) |
| Local storage | JSONL event log as source of truth + SQLite derived projection | [ADR-0002](docs/adr/0002-local-storage.en.md) |
| Vector retrieval | Bundled offline multilingual embedding model + external adapter | [ADR-0003](docs/adr/0003-embeddings.en.md), [ADR-0073](docs/adr/0073-neural-local-embedding.en.md) |
| Isolation | Container backend mandatory at M3; self-contained QEMU microVM runtime shipped via offline bundle/installer | [ADR-0004](docs/adr/0004-container-isolation.en.md), [ADR-0056](docs/adr/0056-qemu-microvm-container-backend.en.md) |
| Evaluator & budgets | Evaluator separate by default; execution/evaluation sub-accounts inside mission budget | [ADR-0005](docs/adr/0005-evaluator-and-budget.en.md) |
| Workers | First-class non-DSH backends via `WorkerAdapter` (CLI, container) | [ADR-0006](docs/adr/0006-heterogeneous-workers.en.md), [ADR-0035](docs/adr/0035-cli-worker-adapter.en.md), [ADR-0056](docs/adr/0056-qemu-microvm-container-backend.en.md) |
| Learning | Failure → classified proposal → human review; never auto-applied | [ADR-0069](docs/adr/0069-failure-proposal-pipeline.en.md) |

## Roadmap

| Milestone | Focus | Status |
|---|---|---|
| **M0** | Design freeze, naming, governance, public repo | Done |
| **M1** `0.1.0-alpha` / `0.1.1-alpha.0` | Budget ledger, estimator/calibration, progressive disclosure, grants, SSRF guard, deterministic fixtures | Closed (M1.1 usable, partial scope; ADR-0010) |
| **M2** `0.2.0-alpha.0` | Mission Runtime, evaluator, crash recovery, structured compaction, real DSH headless kill-recovery smoke | Closed — [docs/m2-acceptance.md](docs/m2-acceptance.en.md) |
| **M3** `0.3.0-beta` | Durable workflows, worktrees, QEMU microVM container isolation, merge queue, conflict/HITL, local models, instance lock | Closed — [docs/m3-acceptance.md](docs/m3-acceptance.en.md) |
| **M4** `1.0.0` | Memory service, neural embeddings + FTS5, failure→proposal, regression gate, tiered routing, memcore bridge, docs/governance | 🚧 In progress (`0.4.0-alpha.0`) — [docs/m4-gates.md](docs/m4-gates.en.md) |

See [docs/DESIGN.md](docs/DESIGN.en.md) for architecture, data model, flows, threat model and exit criteria.

## Contributing

Contributions are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md), [GOVERNANCE.md](GOVERNANCE.md) and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md). Commits require DCO sign-off (`git commit -s`). Security reports go through [SECURITY.md](SECURITY.md) only — never a public issue.

## License & acknowledgements

Cairnline is released under the [MIT License](LICENSE).

It builds on [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (`@deepseek-ai/dsh`), also MIT-licensed, Copyright (c) 2026 DeepSeek. Cairnline is not affiliated with or endorsed by DeepSeek.
