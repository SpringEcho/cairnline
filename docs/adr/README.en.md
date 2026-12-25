> [中文](README.md) | English

# Architecture Decision Records (ADR)

This directory records the finalized architecture decisions for Cairnline. See [`../DESIGN.md`](../DESIGN.en.md) for the design source of truth; ADRs record "why it was decided this way" and the rejected options.

| Number | Title | Status |
|---|---|---|
| [0001](0001-adopt-design-and-name.en.md) | Adopt this design and name it Cairnline | Accepted |
| [0002](0002-local-storage.en.md) | Local storage: JSON event log as source of truth + SQLite derived projection | Accepted |
| [0003](0003-embeddings.en.md) | Vector retrieval: built-in local small model + external API adapter | Accepted |
| [0004](0004-container-isolation.en.md) | Isolation: M3 container backend mandatory, strong isolation delivered with the installation directory | Accepted |
| [0005](0005-evaluator-and-budget.en.md) | Evaluator default model separation; execution/evaluation dual sub-account budgets | Accepted |
| [0006](0006-heterogeneous-workers.en.md) | Heterogeneous workers: first-class support for non-DSH agent backends | Accepted |
| [0007](0007-workflow-engine.en.md) | Orchestration engine: self-developed minimal persistent state machine | Accepted |
| [0008](0008-capability-manifest.en.md) | Capability manifest and delegation decay | Accepted |
| [0009](0009-m11-budget-rollup-and-emergency-limits.en.md) | M1.1 budget emergency limits, aux sub-account rollup, and accounting correction | Accepted |
| [0010](0010-m1-closure-and-m2-gates.en.md) | M1 closed as M1.1 usable version; remaining exit items converted to M2 gates | Accepted |
| [0011](0011-budget-advisory-by-default.en.md) | Budget defaults to advisory (accounting only, no hard block), hard limits opt-in | Accepted |
| [0012](0012-token-calibration.en.md) | Adaptive token estimation calibration by route+purpose (G2 evidence) | Accepted |
| [0013](0013-m2-gate-decisions-and-g3-baseline.en.md) | M2 G1/G2 passed under option A; G3 real A/B baseline | Accepted |
| [0014](0014-g4-official-pricing-and-mission-parent.en.md) | G4 official price list, G3 formal cost report, and mission parent account | Accepted |
| [0015](0015-g3-closure-and-g4-mission-coordinator.en.md) | G3 residual metrics completion and G4 mission parent account integration | Accepted |
| [0016](0016-mission-runtime-first-slice.en.md) | M2 Mission Runtime first slice: persistent task state machine, evaluation, and recovery | Accepted |
| [0017](0017-effect-ledger-and-mission-driver.en.md) | Effect Ledger and MissionDriver (pluggable worker/evaluator nodes) | Accepted |
| [0018](0018-artifacts-and-structured-handoff.en.md) | Content-addressed artifact store and structured Handoff | Accepted |
| [0019](0019-dsh-subagent-adapters.en.md) | DSH Subagent Worker/Evaluator adapters | Accepted |
| [0020](0020-workspace-git-verification-and-artifact-gc.en.md) | workspaceCommit Git verification and ArtifactStore retention policy/GC | Accepted |
| [0021](0021-automatic-tool-effect-interception.en.md) | Automatic tool→EffectLedger interception and attempt session binding | Accepted |
| [0022](0022-plugin-workflow-and-live-effect-wiring.en.md) | Plugin-level MissionRuntime wiring, cairnline_workflow, and live tools/execute interception | Accepted |
| [0023](0023-mission-role-budget-subaccounts.en.md) | Mission execution/evaluation role sub-account budget protection (opt-in) | Accepted |
| [0024](0024-budget-exhaustion-blocks-mission.en.md) | Budget exhaustion automatically blocks Mission (evaluator-budget-exhausted / budget-exhausted) | Accepted |
| [0025](0025-mission-supervisor.en.md) | MissionSupervisor scheduling tick (orphan recovery, automatic resume on budget recovery, optional driver) | Accepted |
| [0026](0026-workflow-authorization.en.md) | cairnline_workflow tool authorization policy (role-based action ACL, opt-in) | Accepted |
| [0027](0027-evaluator-readonly-tool-isolation.en.md) | Evaluator read-only tool isolation (role-based deny set + dynamic refresh) | Accepted |
| [0028](0028-artifact-pinning.en.md) | ArtifactStore reference pinning and pin-aware GC | Accepted |
| [0029](0029-structured-compaction-digest.en.md) | Structured Compaction digest backend (deterministic, budget-constrained) | Accepted |
| [0030](0030-basic-dashboard.en.md) | Basic dashboard (read-only local Dashboard + CLI) | Accepted |
| [0031](0031-host-recovery-acceptance.en.md) | Real DSH host hard-kill recovery acceptance and M2 closure | Accepted |
| [0032](0032-parallel-dag-driver.en.md) | Parallel DAG MissionDriver (M3 first slice) | Accepted |
| [0033](0033-worktree-merge-queue.en.md) | worktree worker isolation + MergeQueue serial integration (M3 second slice) | Accepted |
| [0034](0034-durable-merge-queue-auto-wiring.en.md) | MergeQueue persistence + parallel Driver automatic enqueue (M3 third slice) | Accepted |
| [0035](0035-cli-worker-adapter.en.md) | CliWorkerAdapter non-DSH external CLI worker (M3 fourth slice) | Accepted |
| [0036](0036-container-backend-probe.en.md) | Container backend capability probing and explicit blocked semantics (M3 fifth slice) | Accepted |
| [0037](0037-stale-cleanup-and-idempotent-queue.en.md) | Stale worktree/branch cleanup + MergeQueue idempotent enqueue (M3 sixth slice) | Accepted |
| [0038](0038-merge-queue-file-lock.en.md) | MergeQueue cross-process single-writer lock + in-lock reload (M3 seventh slice) | Accepted |
| [0039](0039-supervisor-periodic-worktree-prune.en.md) | MissionSupervisor tick integrates periodic worktree cleanup (M3 eighth slice) | Accepted |
| [0040](0040-model-router.en.md) | Local/external model routing foundation (M3 ninth slice) | Accepted |
| [0041](0041-http-model-client.en.md) | HTTP model client (local/external OpenAI-compatible routing, M3 tenth slice) | Accepted |
| [0042](0042-merge-conflict-escalations.en.md) | MergeQueue conflict escalation/HITL records (M3 eleventh slice) | Accepted |
| [0043](0043-merge-conflict-task-descriptor.en.md) | Conflict resolution task descriptor + escalation notification callback (M3 twelfth slice) | Accepted |
| [0044](0044-conflict-task-dispatch.en.md) | Materialize conflict escalation into draft Mission (M3 thirteenth slice) | Accepted |
| [0045](0045-conflict-mission-optin-autostart.en.md) | Explicit opt-in auto-start for conflict mission (M3 fourteenth slice) | Accepted |
| [0046](0046-conflict-mission-linkage.en.md) | Conflict escalation ↔ conflict mission linkage persistence and resolution write-back (M3 fifteenth slice) | Accepted |
| [0047](0047-plugin-supervisor-autostart.en.md) | Plugin opt-in supervisor auto-timer + lifecycle release (M3 sixteenth slice) | Accepted |
| [0048](0048-supervisor-single-writer-lock.en.md) | MissionSupervisor multi-instance single-writer lock (M3 seventeenth slice) | Accepted |
| [0049](0049-supervisor-stale-lock-recovery.en.md) | Supervisor stale lock directory reclamation (M3 eighteenth slice) | Accepted |
| [0050](0050-supervisor-lock-heartbeat.en.md) | Supervisor lock heartbeat refresh (M3 nineteenth slice) | Accepted |
| [0051](0051-parallel-repair-acceptance.en.md) | M3 parallel repair end-to-end acceptance fixture (worktree+MergeQueue+conflict resolution+stale worker rejection) | Accepted |

| [0052](0052-container-worker-adapter.en.md) | Container worker adapter + strict blocked execution path (M3 slice 20) | Accepted (self-contained runtime delivery still blocked) |
| [0053](0053-dashboard-hitl-escalations.en.md) | Dashboard HITL conflict escalation view + manual resolution form/endpoint (M3 slice 21) | Accepted (hardened by ADR-0054) |
| [0054](0054-security-consistency-hardening.en.md) | M3 P0 security and consistency stopgap batch (CLI env allowlist, Dashboard CSRF/token, container parameters, state semantics, hot-reload orphan) | Accepted |
| [0055](0055-dispatch-lock-dashboard-cli.en.md) | Conflict task dispatch brought under queue lock + Dashboard CLI mounts MergeQueue (M3 P1 consistency follow-up fix) | Accepted |
| [0056](0056-qemu-microvm-container-backend.en.md) | Self-contained QEMU microVM container backend (M3 slice 22, real execution PASS) | Accepted (offline installer packaging still pending closure) |
| [0057](0057-qemu-offline-runtime-bundle.en.md) | QEMU offline runtime bundle + verification (M3 container delivery closure step 1) | Accepted |
| [0058](0058-qemu-release-zip-artifact.en.md) | QEMU runtime offline release zip artifact + post-extraction smoke (M3 container delivery closure) | Accepted |
| [0059](0059-qemu-worktree-roundtrip.en.md) | QEMU microVM worktree snapshot input + guest file return (M3 container workspace loop) | Accepted |
| [0060](0060-container-parallel-repair-acceptance.en.md) | QEMU microVM container-based parallel repair end-to-end acceptance (M3 exit criteria) | Accepted |
| [0061](0061-local-small-model-runtime.en.md) | Local small model runtime adaptation + real CPU inference smoke (M3 local model) | Accepted |
| [0062](0062-conflict-mission-driver-hitl-notifier.en.md) | Conflict mission real driver completion + HITL notification outbox/webhook | Accepted |
| [0063](0063-general-instance-lock.en.md) | dataDir general single-writer instance lock + lease/fencing | Accepted |
| [0064](0064-m3-restart-acceptance.en.md) | M3 restart-and-resume comprehensive acceptance + M3 closure | Accepted |
| [0065](0065-qemu-runtime-install-wiring.en.md) | QEMU runtime installation wired into plugin default isolated path + offline installer | Accepted |
| [0066](0066-clean-room-install-acceptance.en.md) | Clean-environment offline installation acceptance (release zip → default runtime → real QEMU smoke) | Accepted (same-machine clean-room) |
| [0067](0067-external-api-adapter-acceptance.en.md) | External API adapter path acceptance (real HTTP loopback, not fetch mock) | Accepted (real third-party provider not called due to no key) |
| [0068](0068-memory-service-local.en.md) | M4 Memory Service seam + local hybrid recall + sensitive rejection/audit | Accepted |
| [0069](0069-failure-proposal-pipeline.en.md) | M4 failure→proposal pipeline (manual review, no automatic activation) | Accepted |
| [0070](0070-eval-regression-gate.en.md) | M4 evaluation regression gate (baseline comparison + threshold fail-closed) | Accepted |
| [0071](0071-tiered-model-routing-degradation.en.md) | M4 tiered model routing and budget-aware degradation | Accepted |
| [0072](0072-memcore-bridge-driver-failure-hook.en.md) | memcore read-only export bridge + MissionDriver automatic failure capture hook | Accepted |
| [0073](0073-neural-local-embedding.en.md) | M4 default local neural embedding model (multilingual-e5-small INT8 ONNX) | Accepted |
| [0074](0074-real-external-provider-smoke.en.md) | Real external provider smoke: DeepSeek chat + Alibaba Cloud Bailian embedding | Accepted (real call PASS) |
| [0075](0075-sqlite-fts5-memory-index.en.md) | SQLite FTS5 memory index + hybrid recall | Accepted |
| [0076](0076-memory-tools-memcore-query-regression-cli.en.md) | M4 tool registration, memcore reverse query, and regression gate CI integration | Accepted |

## Adding a New ADR

1. Copy [`template.md`](template.en.md) to `NNNN-kebab-case-title.md` (incrementing number).
2. Status values: Proposed / Accepted / Superseded by NNNN / Deprecated.
3. Proposals that change public interfaces, default policies, or security boundaries should first open an RFC issue, then record the conclusion in an ADR.
4. Superseded ADRs are not deleted; only their status is changed and linked to the new ADR.
| [0081](0081-benchmark-stage3-gate-baseline.en.md) | Stage 3: frozen benchmark baseline, regression gate and nightly real-provider benchmark | Accepted |
| [0082](0082-stage3-real-provider-ab-cost-thresholds.md) | Stage 3 — real-provider task-level A/B (parallel conflict / restart-resume) and cost/output-token gate (Chinese only) | Accepted |
| [0083](0083-default-surface-overhead-reduction.md) | Default tool-surface reduction (new `lean` default preset) (Chinese only) | Accepted |
| [0084](0084-fencing-enforcement-instance-lock.md) | Fencing enforcement and instance-lock coverage for bare-opened runtimes (Chinese only) | Accepted |
| [0085](0085-review-ui-proposal-materialization.md) | Review UI (proposals / memory pending_review) and accepted-proposal materialization (human-triggered, never auto-applied) (Chinese only) | Accepted |
| [0086](0086-security-policy-real-ab.md) | Security-policy real-provider task-level A/B (M4 stage-4) (Chinese only) | Accepted |
| [0087](0087-long-context-real-ab.md) | Stage 4 — long-context / compaction real-provider task-level A/B (pilot) (Chinese only) | Accepted |
| [0088](0088-proposal-pr-changeset.md) | Accepted proposal → PR-level changeset (isolated staging repo + branch/commit + patch + PR body, never auto push/apply) (Chinese only) | Accepted |
| [0089](0089-persistent-vector-index.md) | SQLite persistent vector index (BLOB + brute-force cosine, sqlite-vec-equivalent local solution) (Chinese only) | Accepted |
| [0091](0091-shell-network-ssrf-guard.md) | Bringing shell network egress under the SSRF guard (`builtin:ssrf-shell`) (Chinese only) | Accepted |
| [0092](0092-sensitive-file-guard.md) | Built-in sensitive-file guard (`builtin:sensitive-file`, approval required by default) (Chinese only) | Accepted |
| [0093](0093-adaptive-orchestration-verifier-retry.md) | Adaptive orchestration routing (OrchestrationPolicy / AutoPilot v2) and verifier-driven retry (Chinese only) | Accepted |
| [0094](0094-best-of-n-executor.md) | Best-of-N executor (isolated candidate worktrees / verifier selection / budget caps; wired into MissionDriver and AutoPilotRunner) (Chinese only) | Accepted |
| [0095](0095-orchestration-ab-pilot.md) | Same-budget orchestration A/B pilot (single-pass vs verifier-retry vs best-of-N; real provider; all 3 synthetic tasks saturated p=1) (Chinese only) | Accepted |
| [0096](0096-sensitive-file-guard-hardening.md) | Sensitive-file guard hardening (.envrc/.yarnrc.yml, cloud CLI/SSO caches, browser credential stores, keychain) (Chinese only) | Accepted |
| [0097](0097-repo-bestofn-verifier-retry-ab.md) | Real repo-level p<1 task repo-bestofn same-budget A/B (single-pass 0/2, verifier-retry 2/2, best-of-N 0/2) (Chinese only) | Accepted |
| [0098](0098-repo-guard-verifier-retry-replication.md) | Second real repo-level p<1 task repo-guard: replicates verifier-retry 2/2 vs single-pass 0/2 vs best-of-N 0/2 (Chinese only) | Accepted |
