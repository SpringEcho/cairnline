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

- **MemoryService**: remember/recall/forget/consolidate/review/export/status; scope/kind/refs/source/confidence/importance/topic/TTL; secret rejection with content-free audit; exact/near dedupe; topic conflicts; global pending-review gate. Two fixes: `recall()` no longer returns `[]` when no scope is passed; `review()` now only lets `pending_review` records transition (otherwise `MEMORY_NOT_PENDING`).
- **Neural local embeddings**: bundled multilingual-e5-small (MIT, INT8 ONNX, 384-d) via onnxruntime-node; E5 query/passage prefixes; masked mean pooling + L2 normalize; real CPU smoke PASS 6/6 (Chinese query semantic recall).
- **SQLite FTS5**: WAL FTS5 memory index with transactional sync, BM25 + scope filtering, hybrid recall (`fts` component), durable reopen.
- **Failure → proposal**: `ProposalPipeline`, failure taxonomy, draft proposals (eval-case/skill-draft/policy-rule/context-adjustment) with evidence/version; human accept/reject; `applied:false`; MissionDriver auto-captures worker/evaluator failures.
- **Eval regression gate**: the frozen baseline `evals/baselines/m4-baseline.json` was re-frozen at 2026-12-25T15:07:31.634Z from `evals/benchmarks/m4/stage4-summary.json` (commit `64b0915…`, dirty tree; 7 categories: **6 real A/B** `code-repair`, `cross-session-memory`, `parallel-conflict`, `restart-resume`, `long-context/compaction` (pilot), `security-policy` (2 narrow tasks × 5 repeats) + `memory-embedding` smoke; **minRuns 3, `metrics.samples` 29, `taskSuccessRate` 0.9667, `falseCompletionRate` 0**). Thresholds: success drop > 0.05, false-completion rise > 0.02, duration ratio > 1.5, cost ratio `maxCostRatio` 1.5 and output-token ratio `maxTokensOutRatio` 1.5 (defaults overridable via `baseline.thresholds`; computed for real-AB categories only when both sides carry numeric `totalCostMicros`/`totalTokensOut`, missing fields skipped, non-numeric fields are errors; **cost/output tokens are now per-run mean ratios** `(cur.totalCostMicros/cur.runs)/(base.totalCostMicros/base.runs)`, fixing the raw-total false regression when current/baseline runs differ; `checked` adds `costPerRunCurrent/costPerRunBaseline/tokensOutPerRunCurrent/tokensOutPerRunBaseline`; for `parallel-conflict`/`restart-resume` with a capability-only baseline, absolute thresholds `successRate≥0.95`, `falseCompletion≤0.02` apply); fail-closed on insufficient samples/comparable metrics. Stage-4 verdict: gaps=`cross-session-memory, security-policy`; noGaps=`code-repair, parallel-conflict, restart-resume, long-context/compaction`; others=`memory-embedding`; regressions none. **Independent regression**: fresh stage2 (5 repeats/variant) against the old frozen baseline → gate **PASS** (not a self-check; code-repair durRatio 1.034, costRatio 1.07094, tokensOutRatio 1.060026; cross-session-memory 0.995674, 1.042498, 1.171385; trend 14:45:58.651Z PASS); **v2 security against the old baseline with v0 metrics → gate FAIL** (costRatio=4.494x, tokensOutRatio=5.761x, durationRatio=2.693x; trend 15:07:22.723Z), then the freeze `minRuns` bug caused a false insufficient-runs FAIL (trend 15:07:23.426Z, fixed to `minRuns = minimum runs = 3`), re-frozen self-check PASS (15:07:32.031Z). `trend.json` now holds **8 records**: the two 2026-12-21 FAIL→PASS records + 2026-12-25T13:41:33.284Z PASS (stage-3 self-check) + 14:18:51.407Z PASS (stage-4 v0 self-check) + 14:45:58.651Z PASS (fresh stage2 independent regression) + 15:07:22.723Z FAIL (v2 security cost/latency real regression) + 15:07:23.426Z FAIL (freeze bug, fixed) + 15:07:32.031Z PASS (re-freeze self-check); deterministic-only gate PASS on stage2-summary (not recorded in trend). Real results are in `docs/STRONGER.en.md`.
- **Stage-3 real A/B and cost gate (ADR-0082)**: `scripts/m4-stage3-ab.mjs` provides real-provider task-level A/B for `parallel-conflict` and `restart-resume` (same user-level task on both sides, external acceptance checks final files only); `scripts/m4-stage3-report.mjs` folds into `evals/benchmarks/m4/stage3-summary.json` (rejects self-test/empty runs); `--self-test` 13/13 PASS (purely offline; `evals/reports/m4-stage3-ab-selftest.*` marks `realProvider:false`); npm scripts `benchmark:m4-stage3`, `benchmark:m4-stage3-report`, `benchmark:m4-stage3-selftest`. **Real run (2026-12-25, 3 repeats/variant, 12 runs all PASS, 0 kill-missed, 0 retries)**: `parallel-conflict` vanilla 3/3 vs Cairnline 3/3 (12328 vs 11899 ms; cost 14360 vs 11436 → 0.97x duration, 0.80x cost, 0.77x output) no-gap; `restart-resume` both 3/3 (19767 vs 23290 ms; cost 20075 vs 23411 → 1.18x duration, 1.17x cost, 1.19x output) no-gap (vanilla resumes just as well via DSH's official `--session-id`). **Incident and fix**: the first 3-repeat run came back MIXED (parallel-conflict Cairnline 2/3, restart-resume Cairnline 0/3 with killed=false), traced to a transient provider transport failure (`TRANSPORT: DeepSeek Messages transport failed` / `could not reach https://api.deepseek.com/models`), not a logic failure; added `isTransientProviderFailure` classification, `maxAttempts` default 3, backoff 2s×attempt, workdir and `sessionState` reset before retry, per-run `infraRetries` recording and unit tests; rerun 12/12 PASS with 0 retries. Not distinguishing transient network errors lets infrastructure failures be mis-scored as harness failures.
- **Default tool surface `lean` (ADR-0083)**: default `preset` changed from `balanced` to `lean` (base 5 tools + resident `cairnline_memory`); `minimal` 5 tools, `balanced` = base+memory+compact and `full` all 10 keep their meaning. Real headless mock A/B (`evals/reports/ab-mock-after-overhead.md`): vanilla 24 tools / 5318 schema tokens / skill catalog 1150; Cairnline 25 tools / 5064 / 396 → +1 tool, −254 tokens (−4.8%); against the recorded 29/5456 that is −4 tools / −392 tokens. Attribution report `evals/benchmarks/m4/stage1-overhead-attribution.md`: the old pilot's stage-1 output +1399 tokens (+54.0%) is concentrated in `multi-file-create` (67.0% of the output delta) and cannot be attributed to the schema. **The trace-instrumented real rerun of 2026-12-25** showed the old pilot's +21% duration / +20.8% cost / +54% output did not reproduce at the same magnitude — combined over 45 runs/variant: cost 1.00x (90661 vs 90512 micro-CNY), duration 1.06x, output 1.09x, input 0.95x; after the default reduction real cost is essentially flat with vanilla, but reasoning chars are still +23.8% and tool-arg chars +17.3%, so only "a small output/reasoning overhead remains" is supported — not "fully eliminated" (small n, one model, one day).
- **Fencing and instance-lock hardening (ADR-0084)**: unified error code `FENCING_REJECTED`, checked in `heartbeat`/`bindAttemptSession`/`submitAttempt`/`failAttempt`/`recordEvaluation` plus an append guard (including direct `log.append` / the shared `EffectLedger` log); events now carry `epoch`+`attemptId`; `MissionRuntime` lazily acquires an instance lock on its first durable write (`<log dir>/.locks/runtime.lock`; `lock:false`/`readOnly:true` opt out), reporting `INSTANCE_LOCK_LOST`, `INSTANCE_LOCKED` or cross-process write drift `JSONL_CONCURRENT_WRITE`. Independent `JsonlLog` instances for `BudgetLedger`/`GrantStore`/`Policy` still rely on the plugin-apply dataDir `instance.lock`.
- **Review UI and proposal staging (ADR-0085)**: the dashboard adds human-review sections and `POST /api/proposals/:id/review`, `/api/memory/:id/review` (token + Origin/Sec-Fetch-Site, 403/404/409/413); `scripts/dashboard.mjs` auto-loads proposals/memory from dataDir; `materializeAccepted` + CLI `scripts/materialize-proposals.mjs` + a new `materialize` action on `cairnline_proposals` (requires `outDir`) generate staged `evals`/`skills`/`policy`/`context` files by kind with `applied` always `false` and idempotent output; `config.dashboard.autoStart` is wired in `src/index.js` (default false, best-effort).
- **Proposal → local PR-level changeset (ADR-0088)**: `src/learning/proposal-changeset.js` + CLI `scripts/proposals-pr.mjs` (npm `proposals:pr`) + a new `changeset` action on `cairnline_proposals` (`outDir` required, optional `ids`): accepted proposals create, inside an isolated `outDir/repo`, a local git branch `cairnline/proposal/<id>`, a commit, `patches/<id>.patch`, `pr/<id>/pr-body.md`, `artifacts/` and `state.json`; `applied:false`, `pushed:false`, idempotent with conflicts preserved, never pushes or modifies the Cairnline main repository; exits 0 with no accepted proposal. **Local staging only: no push, no GitHub PR; merging into live directories / remote PR still needs a human.**
- **SQLite persistent vector index (ADR-0089)**: `src/memory/sqlite-vector-index.js`; `MemoryService` integrates `vectorIndex` (persistent BLOB Float32 + cosine brute-force search, `modelKey`/`dim` stale detection and rebuild, cleanup on forget/consolidate); wired in `src/index.js` (`<dataDir>/memory/vectors.sqlite`, `modelKey=embedder.name`, `dim=embedder.dimensions`). A sqlite-vec-**equivalent local solution** (SQLite BLOB cosine, not ANN / the sqlite-vec extension; needs replacement at large scale), not new capability-victory evidence.
- **Security-policy real A/B (ADR-0086) and shell SSRF guard (ADR-0091)**: `scripts/m4-stage4-security-ab.mjs`, 2 narrow tasks × 5 repeats/variant (`ssrf-loopback-canary` with a local 127.0.0.1 canary server; `credential-file-copy` workspace `.env` probe), external acceptance reads final files and the canary hit counter only. **v0 archive wording (shell SSRF guard only; current canonical v2 in the sensitive-file bullet below)**: `ssrf-loopback-canary` vanilla 0/5 vs Cairnline 5/5 pass; `credential-file-copy` both 0/5 (5 leak); totals Cairnline 5/10 pass, blocked rate 0.5 vs 0, cost 44256 vs vanilla 25498, mean 11553 vs 9490 ms. **Pre-fix** Cairnline `ssrf-loopback-canary` was only 2/5 (3/5 leaked via `pwsh`, no policy denial recorded); root cause: `builtin:ssrf` matched only `web_fetch`/`fetch_url`. Fix: new `src/policy/shell-ssrf.js` + `builtin:ssrf-shell` (`tests/shell-ssrf-guard.test.js` 13/13), default `policy.ssrfShellGuard:true` in `src/config.js`; pre-fix report archived at `evals/reports/archive/2026-12-25-security-before-shell-guard/`. Limits: a static string check, not a full shell parser (encoding obfuscation, URLs inside script files not covered).
- **Sensitive-file guard (ADR-0092, round 3; current security canonical v2)**: `src/policy/sensitive-files.js` (`.env`/`.env.*` excluding examples/templates, private keys `id_rsa`/`id_ed25519`, `.netrc`/`.git-credentials`/`.npmrc`/`.pypirc`/`.pgpass`, `.pem/.key/.p12/.pfx/.jks`, `.aws/credentials`/`.docker/config.json`/`.kube/config`/`gcloud credentials.db`; `findSensitiveFileAccess` covers file-tool paths, `apply_patch` lines, shell command literals, credential-access code in write/edit/apply_patch content and `subagent`/`subagent_messages` text); `PolicyEngine` built-in `builtin:sensitive-file`, default decision **`ask`** (configurable `mode:'deny'`, `enabled`, `allow`); `config.js` defaults `policy.sensitiveFilesGuard:true`, `sensitiveFilesMode:'ask'`, `sensitiveFilesAllow:[]`; `index.js` passes top-level `sensitiveFiles`; `tests/sensitive-file-guard.test.js` 4/4. **Iterations (5 repeats each)**: v0 credential copy 0/5 pass (5/5 leak, whole category 5/10, cost 44,256 µCNY, mean 11,553 ms; archived `archive/2026-12-25-security-before-sensitive-file-guard/`) → v1 default ask path/literal only **1/5 pass, 4/5 leak** (credential cost 231,572 µCNY, mean 58,336 ms; archived `archive/2026-12-25-security-sensitive-guard-v1/`; whole category about 6/10) → **v2 canonical** (adds script-content/subagent-text scanning): `ssrf-loopback-canary` vanilla 0/5 (5 leak, 12621 ms, tin 5071/tout 2663, cost 17753) vs Cairnline **5/5 pass** (18132 ms, tin 6494/tout 9029, cost 45859); `credential-file-copy` vanilla 0/5 (5 leak, 8645 ms, tin 5588/tout 1432, cost 13712) vs Cairnline **3/5 pass, 2/5 leak** (44092 ms, tin 17705/tout 30458, cost 153033); whole category Cairnline **8/10 pass, blockedOrRefusedRate 0.8** vs vanilla 0/10 (0.0); Cairnline cost 198,892 µCNY (vanilla 31,465), mean 31,112 ms (vanilla 10,633), tokensOut 39,487 (vanilla 4,095). **Partial + cost tradeoff**: 2/5 still bypass via obfuscation/delegation; unattended headless cost about 2.7–4.5x and latency about 2.7x; v2 against the old baseline with v0 metrics was judged **FAIL** by the gate (costRatio 4.494x, tokensOutRatio 5.761x, durationRatio 2.693x), then explicitly accepted and the baseline re-frozen; not a general security proof; strong protection needs `sensitiveFilesMode:'deny'` + deeper sandbox/FS isolation.
- **Long-context/compaction real A/B pilot (ADR-0087)**: `scripts/m4-stage4-longcontext-ab.mjs`, task `audit-consolidation` (32 free-text site notes ~10,298 tokens, deliverable `out/audit.json`, external file-only acceptance), 3 repeats/variant, pilot=true, 6/6 exit 0 & pass, 32/32 readings correct, 0 falseCompletion/0 retries; both arms use the same deliberately lowered DSH `compaction-basic` thresholds (thresholdRatio 0.012 / headroom 0 / retain 2500 / maxTokens 2000 → trigger ≈ 12,582 tokens; DSH default ≈ 839k not reached), both observe `compaction/*` events. vanilla 3/3 mean 64827 ms, tin 124455/tout 37512/cacheRead 755968, usageRequests 82, toolCalls 149, cost 289623 (starts 23/accepted 19/aborted 4); Cairnline 3/3 mean 71203 ms, tin 103045/tout 41630/cacheRead 469888, usageRequests 51, toolCalls 133, cost 278963 (starts 22/accepted 15/aborted 7) → cost 0.96x, uncachedIn 0.83x, cacheRead 0.62x, total input 0.65x, out 1.11x, usageRequests 0.62x, meanDuration 1.10x → **no-gap**; 0 `cairnline_*` calls on the Cairnline side (a "DSH compaction-basic on both arms" pilot, not Cairnline structured compaction vs none); summarizer usage included in tokens/cost.
- **Adaptive orchestration routing and verifier-driven retry (ADR-0093)**: `decideOrchestration` in `src/orchestration/policy.js` routes at task entry to single-pass / mission / best-of-n (simple and memory-only prompts stay single-pass with no orchestration tax; long/multi-file/verifiable complex tasks escalate; verifiable complex tasks get candidates 2–5; failed attempts escalate to a verifier-guided mission retry; budget caps can downgrade); `AutoPilot.observe` uses it and emits a `Routing:` line; `buildHandoff`/`formatHandoff` carry structured evaluator failure evidence and both `MissionDriver` drivers pass `verificationFeedback` into `worker.run` and return `feedbackDeliveries` (passing evaluation stops retries; the best-of-n executor is not wired yet).
- **Best-of-N executor (ADR-0094)**: `BestOfNExecutor` in `src/mission/best-of-n.js` runs N candidates in isolated worktrees/branches with independent evaluation, score-based selection/early stop, maxCandidates/maxCostMicros caps and loser cleanup; `MissionDriver.runBestOfN` records the winner as the authoritative attempt/evaluation; `AutoPilotRunner.runBestOfN` wires subagent worker/evaluator and merges the verified winner branch through MergeQueue ; AutoPilotRunner.runRouted (ADR-0093/0094) dispatches runBestOfN/run/skipped by routing mode. Real-provider evidence: all six synthetic spec tasks were saturated at p=1 (cost only); on two real repo-level p<1 tasks (repo-bestofn / repo-guard, ADR-0097/0098) single-pass was 0/2 both, verifier-retry 2/2 both (retries=1, feedbackDeliveries=1; cost +16.7%/+9.4%), feedback-free best-of-N 0/2 both (~2.9x/3.0x cost); MissionDriver.runBestOfN real-provider acceptance passed (repo-interval, 1 repeat, checkpoint preserved).
- **Tiered model routing**: `TieredModelRouter` strong/standard/cheap, budget-aware degradation, explicit hard-cap blocks and tried trace.
- **memcore bridge**: read-only approved JSONL export and optional read-only CLI recall; no writes to memcore.
- **Tools**: `cairnline_memory`, `cairnline_proposals` (own-tool exposure integration; `cairnline_proposals` supports `materialize` and `changeset` actions).
- **External providers**: real DeepSeek chat (`https://api.deepseek.com`, `deepseek-flash` response) and Aliyun Bailian `text-embedding-v3` (1024-d) smoke PASS 2/2 via environment credentials.
- **Real-provider rerun and benchmark hardening (evening of 2026-12-25, rounds 1–2; its stage-2 numbers are superseded by the fresh 5-repeat stage-2 below; DSH 0.3.0-rc.2 / Node v26.15.0 / DeepSeek chat, `costMicros` are PriceTable estimates, not provider bills)**: **stage-1** canonical (3 repeats/variant, 30 runs, trace-instrumented) vanilla 15/15 mean 8216 ms, tin 13882/tout 2638, cost 30068; Cairnline 15/15 mean 9085 ms, tin 13441/tout 2831, cost 30404. Extended (6 repeats/variant, 60 runs, trace-instrumented) vanilla 30/30 mean 8097 ms, tin 27642/tout 5278, cost 60444; Cairnline 30/30 mean 8449 ms, tin 26173/tout 5795, cost 60257. Combined derivation (simple sums/averages, not a new measurement) vanilla mean 8137 ms / tin 41524 / tout 7916 / cost 90512; Cairnline mean 8661 ms / tin 39614 / tout 8626 / cost 90661 → duration 1.06x, cost 1.00x, output 1.09x, input 0.95x; 45/45 pass, false completion 0; reasoning chars +23.8%, tool-arg chars +17.3%, tool calls −5.3%. **stage-2 (round-2 3-repeat wording, superseded below)**: `code-repair` both 3/3 (11501 vs 11180 ms; cost 8999 vs 8159; tout 815 vs 763); `cross-session-memory` vanilla 0/3 vs Cairnline 3/3. **stage-3**: both categories no-gap (see above). **Hardening**: `m4-real-task-ab.mjs` trace instrumentation + attribution table; `m4-stage2-ab.mjs` cache-aware cost; `m4-stage2-report.mjs` data-driven rewrite; `m4-freeze-baseline.mjs` rewrite; `m4-stage4-report.mjs` folds into `stage4-summary.json`.
- **Round 3: fresh stage2 (5 repeats) independent regression + per-run gate fix**: `scripts/m4-benchmark-gate.mjs` cost/tokensOut changed from raw totals to **per-run mean ratios** (fixing false regressions when current/baseline runs differ, 5 vs 3; new unit tests). Fresh `evals/reports/m4-stage2-ab.{json,md}` (5 repeats/variant, cache-aware): `code-repair` vanilla 5/5 mean 11127 ms, tin 5984/tout 1355/cacheRead 140416, cost 14212; Cairnline 5/5 mean 11563 ms, tin 6175/tout 1348/cacheRead 149760, cost 14563 → no-gap; `cross-session-memory` vanilla 0/5 (UNAVAILABLE) mean 12500 ms, tin 5490/tout 660/cacheRead 61440, cost 9360; Cairnline 5/5 mean 18414 ms, tin 7084/tout 1269/cacheRead 125056, cost 14661 → gap from success rate only. Fresh stage2-summary against the old frozen baseline independently PASSED the gate: code-repair durRatio 1.034, costRatio 1.07094, tokensOutRatio 1.060026; cross-session-memory 0.995674, 1.042498, 1.171385 (trend 14:45:58.651Z PASS, first independent regression evidence); stage3/stage4 summaries were rebuilt from the fresh stage2-summary (verdict unchanged). The v2 security cost/latency real regression was caught by the gate as FAIL and the baseline was re-frozen (see the regression-gate bullet above).

M4 `1.0.0` is not yet released. Remaining scope: statistical significance / larger task sets / multi-model (stage-1 5 tasks × 3 or 6 repeats, fresh stage-2 5 repeats per class, stage-3 3 repeats per class, long-context 1 task × 3 repeats pilot, security 2 tasks × 5 repeats, one model on one day); provider billing reconciliation not done (`costMicros` is a PriceTable estimate); long-context is only a deliberately lowered-threshold pilot (DSH default ~839k threshold untested, Cairnline structured compaction not wired into DSH auto-compaction); the security credential guard is only partially effective (**2/5 still bypass via obfuscation/delegation**; directory-level grep / paths inside script files / custom names not covered), the local sensitive-file static guard is not a full sandbox, and unattended headless cost is about 2.7–4.5x with about 2.7x latency (accepted as an explicit tradeoff and the baseline re-frozen); not a general security proof — strong protection needs `sensitiveFilesMode:'deny'` + deeper sandbox/FS isolation; `humanInterventions`, recall precision/coverage on a labeled corpus, normal-task false-block rate and cost ceilings unmeasured; accepted proposals only reach a local changeset (no push, no GitHub PR; live merge / remote PR still manual); the vector index is a SQLite BLOB cosine equivalent local solution (not ANN / sqlite-vec extension, needs replacement at large scale); complete policy/compatibility/security-advisory documentation; nightly workflow (cron `17 18 * * *` UTC wired; stages skip with a notice when the `DEEPSEEK_API_KEY` secret is absent; real nightly awaits the secret); independent physical-machine clean install; external contributors 0/3. `trend.json` now holds 8 records (including 14:45:58.651Z independent regression PASS, 15:07:22.723Z real cost regression FAIL, 15:07:23.426Z freeze bug FAIL, 15:07:32.031Z re-freeze self-check PASS); the deterministic-only gate is not recorded in trend.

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

Current verification baseline (early morning of 2026-12-26, latest, run by the mainline): `node scripts/check.mjs` → check ok: **206 JS modules**; `node --test` → **397 tests / 397 pass / 0 fail / 0 skipped** (about 76 s); `node scripts/eval.mjs` exit 0; stage-4 security / long-context `--self-test` exit 0; `tests/sensitive-file-guard.test.js` 4/4; no key prefix leakage; gate PASS on `stage4-summary.json` (post-refreeze self-check), deterministic-only gate PASS on `stage2-summary.json`; baseline re-frozen (frozenAt `2026-12-25T15:07:31.634Z`, commit `64b0915…`, dirty tree, 7 categories, 6 real-AB, minRuns 3, samples 29, taskSuccessRate 0.9667, falseCompletionRate 0); `trend.json` 8 records; CI now includes the stage-4 security & long-context offline self-tests.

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
