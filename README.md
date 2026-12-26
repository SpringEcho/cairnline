# Cairnline

> [中文](README.zh.md) | English

**Long-running coding agents that survive crashes, prove their work, and stay within budget.**

Cairnline is a **Harness+ plugin layer** for DeepSeek Harness (DSH). Without forking DSH, it adds durable missions, a budget ledger, isolated execution, independent verification, and a failure-feedback retry loop.

`v0.4.0-alpha.0` · MIT · 410 tests · 206 JS modules

[Quickstart](docs/QUICKSTART.md) · [Real A/B evidence](docs/STRONGER.en.md) · [Design](docs/DESIGN.en.md) · [Roadmap](ROADMAP.md)

---

## The short version

A normal coding agent is turn-scoped: it forgets when the turn ends, completion is self-reported, and a failure starts over from scratch. Cairnline turns the work into a durable mission:

- **Nothing gets lost** — goals, workflows, attempts and checkpoints are persisted first; crashes and restarts are recoverable.
- **Completion needs evidence** — an independent evaluator decides pass/fail; a pass requires real test/command/diff/hash evidence, not the model's claim.
- **Failures get repaired** — the evaluator's failure evidence is fed back to the worker for a targeted next attempt.
- **Parallel work does not collide** — every attempt/candidate gets an isolated worktree and branch; the winner is merged through a serialized merge queue.
- **Budgets have ceilings** — mission and evaluator sub-accounts keep a ledger; over-budget work degrades or stops.

## Real results (early evidence, not marketing numbers)

Two real repo-level p<1 tasks in a same-budget, three-arm A/B (DeepSeek chat, 2 repeats/arm):

| Task | single-pass | verifier-retry | feedback-free best-of-N |
|---|---:|---:|---:|
| `repo-bestofn` (implement BestOfNExecutor; hidden `tests/best-of-n.test.js`) | 0/2 | **2/2** (cost +16.7%) | 0/2 (~2.9x cost) |
| `repo-guard` (implement sensitive-file guard; hidden 11 real guard tests) | 0/2 | **2/2** (cost +9.4%) | 0/2 (~3.0x cost) |

**How to read this:**

- The proven gain today comes from **verifier-retry**: both tasks went from 0/2 to 2/2 with one extra call.
- **Feedback-free best-of-N has not shown value**: it only samples more candidates at higher cost. On six synthetic spec tasks all three arms saturated at p=1, so orchestration only added cost.
- This is early evidence: 2 tasks × 2 repeats/arm, one model on one day, tasks are Cairnline's own repo snapshots, **not statistically significant**. It is not proof of being "better than every other harness".

Full numbers, methodology and negative results: [docs/STRONGER.en.md](docs/STRONGER.en.md); raw reports live in `evals/reports/`, baselines in `evals/baselines/`.

## What Cairnline does

| Capability | What you get | How it works |
|---|---|---|
| **Durable missions & orchestration** | Long tasks survive process/crash restarts; failures become targeted retries | Event-sourced MissionRuntime, checkpoint/handoff, DAG concurrency, fencing/leases, `verifier-retry`, `BestOfNExecutor`, adaptive routing (single-pass / mission / best-of-n) |
| **Isolated execution** | Parallel agents/candidates do not stomp on each other's files; isolation never silently degrades | Per-task/candidate worktree + branch, persistent `MergeQueue`, worktree/CLI/QEMU microVM workers |
| **Auditable completion** | "Done" is evaluator + evidence, not a model claim | Independent evaluator, read-only evaluator isolation, evidence hashes/test output, budget ledger, failure→proposal |
| **Context & memory** | Cross-session project facts; failures become reviewable proposals | MemoryService, multilingual-e5-small 384-dim ONNX embeddings, SQLite FTS5, persistent vector index, read-only memcore bridge |
| **Policy & security** | Credentials/network/tool actions are governed by default; decisions are audited | Declarative policy, default `ask`/optional `deny`, approval grants, sensitive-file guard, shell SSRF guard |
| **Models & tools** | Swappable/cloud/local models under budget; a small default tool surface | `lean` default preset, `ModelRouter`/`TieredModelRouter`, local llama.cpp, OpenAI-compatible clients, DeepSeek/Aliyun Bailian external-provider smoke |

## Quickstart

Requirements: DSH `0.3.x` (verified against `0.3.0-rc.2`), Node `>=24.22.3`.

```powershell
git clone https://github.com/SpringEcho/cairnline.git
cd cairnline
npm run onboard
```

`npm run onboard` installs dependencies, wires DSH/profile, provisions runtime assets (QEMU microVM runtime, multilingual-e5-small embedding model, optional local model) and runs `doctor`. If the QEMU runtime is missing, container isolation returns an explicit `blocked` state instead of silently falling back to a shared worktree.

Offline install, partial provisioning, health checks and first-use examples: **[Quickstart](docs/QUICKSTART.md)**.

Deterministic checks need no API key:

```powershell
npm run check
npm test
npm run eval
```

## Who it is for / not for

**Good fit:**

- People running multi-step coding/engineering tasks on DSH who want tasks to survive failures and retry with evidence.
- Individuals or teams needing isolated candidates, serialized merges, budget caps, audit records and human review gates.
- Windows users who want an isolated execution environment without Docker/WSL or admin rights (QEMU microVM backend).

**Not yet a fit:**

- One-shot Q&A or one-line edits — direct single-pass is cheaper.
- Expecting 1.0-stable APIs or production SLAs — this is `0.4.0-alpha.0`, M4 in progress.
- Treating policy guards as a kernel sandbox or security proof — they are heuristic defense-in-depth; strong isolation requires containers/VMs and `deny` policy.

## Status and boundaries

- **Version**: `0.4.0-alpha.0`. M1/M2/M3 (`0.3.0-beta`) are closed; M4 (`1.0.0`) is in progress.
- **Verification snapshot**: `node --test` **410/410 pass**; `check.mjs` **206 JS modules**; `eval.mjs` exit 0; stage5 `--self-test` **6/6**; CI green on windows-latest + ubuntu-latest.
- **Security guards**: 55 guard cases (shell SSRF 12 + sensitive files 4 + hardening 39). Default `ask`, optional `deny`; boundaries in [docs/policy.md](docs/policy.md).
- **Nightly**: `.github/workflows/m4-benchmark.yml` runs on `workflow_dispatch` + cron `17 18 * * *` UTC; without the `DEEPSEEK_API_KEY` secret, stages skip gracefully and the run stays green. Real nightly results still await the secret.
- **M4/1.0 exit conditions still unmet**: external contributors merged **0/3**; independent physical-machine clean install not verified; real nightly needs the secret; statistical power, larger task sets, multi-model comparisons and billing reconciliation remain open.
- **Security disclaimer**: heuristic guards will keep meeting new bypasses and have not had an independent third-party audit; default `ask` is not encryption or full DLP.

Full status and per-item evidence: [docs/m4-gates.en.md](docs/m4-gates.en.md) and [docs/STRONGER.en.md](docs/STRONGER.en.md).

## Design principles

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

## Documentation map

| To learn about | Read this |
|---|---|
| Install / first use | [docs/QUICKSTART.md](docs/QUICKSTART.md) |
| Real A/B results, negative results, limits | [docs/STRONGER.en.md](docs/STRONGER.en.md) |
| M4 gates and open items | [docs/m4-gates.en.md](docs/m4-gates.en.md) |
| Policy, approvals and security boundaries | [docs/policy.md](docs/policy.md), [SECURITY.md](SECURITY.md) |
| Design and implementation | [docs/DESIGN.en.md](docs/DESIGN.en.md), [docs/DETAIL.md](docs/DETAIL.md) |
| Architecture decision records | [docs/adr/README.en.md](docs/adr/README.en.md) |
| Roadmap and acceptance | [ROADMAP.md](ROADMAP.md), [M3 acceptance](docs/m3-acceptance.en.md) |
| Contributing and governance | [CONTRIBUTING.md](CONTRIBUTING.md), [GOVERNANCE.md](GOVERNANCE.md) |

## Key decisions

| Topic | Decision | Record |
|---|---|---|
| Name | Cairnline (`cairn` marker + `line` route) | [ADR-0001](docs/adr/0001-adopt-design-and-name.md) |
| Local storage | JSONL event log as source of truth + SQLite derived projection | [ADR-0002](docs/adr/0002-local-storage.md) |
| Vector retrieval | Bundled offline multilingual embedding + external adapters | [ADR-0003](docs/adr/0003-embeddings.md), [ADR-0073](docs/adr/0073-neural-local-embedding.md) |
| Isolation | Container isolation by default; self-contained QEMU microVM runtime via offline bundle | [ADR-0004](docs/adr/0004-container-isolation.md), [ADR-0056](docs/adr/0056-qemu-microvm-container-backend.md) |
| Evaluator and budget | Independent evaluator by default; mission budgets with evaluator sub-accounts | [ADR-0005](docs/adr/0005-evaluator-and-budget.md) |
| Learning loop | Failure → classified proposal → human review; never auto-applied | [ADR-0069](docs/adr/0069-failure-proposal-pipeline.md) |

## Contributing

Contributions are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md), [GOVERNANCE.md](GOVERNANCE.md) and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md). Commits require DCO sign-off (`git commit -s`). Report security issues privately through [SECURITY.md](SECURITY.md), not public issues.

## License and acknowledgements

Cairnline is [MIT licensed](LICENSE).

Built on [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (`@deepseek-ai/dsh`), also MIT licensed, Copyright (c) 2026 DeepSeek. Cairnline is an independent community project, not affiliated with or endorsed by DeepSeek.
