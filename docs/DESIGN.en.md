> [中文](DESIGN.md) | English

# Cairnline Design Document

> **Durable Mission Runtime for DeepSeek Harness**
> Project name: **Cairnline** (named after M0 duplicate check, see 4.2)

| Item | Content |
|---|---|
| Document status | **Frozen v1.0 — M0 passed (design frozen)** |
| Date | 2026-12-19 |
| License | MIT (project code and documentation) |
| Baseline | `@deepseek-ai/dsh` 0.3.0-rc.2 (MIT, Copyright (c) 2026 DeepSeek) |
| Relationship | Unofficial community project; does not fork the DSH kernel, layers on top as a DSH bundle / plugin |
| Repository | `https://github.com/SpringEcho/cairnline` (public, MIT) |
| npm scope | `@cairnline/*` (no registry occupancy found; register at publish time, fallback names see 4.2) |
| Current stage | **M0 complete**: design frozen, naming finalized, public repository and governance docs established; next is M1 |

---

## 1. Summary

DSH already provides a clean, replaceable agent kernel: a Cordis plugin tree, an event-sourced session log, a gated tool execution pipeline, and capability seams such as sandbox / approval / llm / fs / subagent. But it is currently a **turn-level harness**: goals, workflows, background jobs, and file snapshots do not survive a process, completion determination relies on the model's self-report, context is passively summarized, multi-agent has no isolation or merging, and permissions only cover file writes.

**Cairnline is an overlay built specifically for "strength" (Harness+)**, without modifying the DSH kernel, filling in five things through official extension points:

1. **Mission Runtime** — long-running tasks that are durable, resumable, budgeted, and certified complete by an independent evaluator.
2. **Durable Orchestration** — checkpoint-resumable workflows, a task board with leases and fencing tokens, per-worker isolated workspaces, and a merge queue.
3. **Context & Memory** — precise token metering, context dynamically assembled by budget, progressively disclosed tools/skills, structured checkpoints, and retrievable layered memory.
4. **Policy & Security** — a declarative policy engine, memorable/revocable authorizations, a credential proxy, network egress and SSRF protection, and capability-attenuated delegation.
5. **Eval & Learning** — measured against eval sets and trajectories, establishing an accumulative loop of "failure → case → skill/policy proposal → human review".

Design philosophy: **measure first, then be powerful; durable first, then autonomous; rules go into policy, not prompts; completion relies on evidence, not self-report; replace providers, don't fork the kernel.**

---

## 2. Background and Problems

### 2.1 Current Baseline (DSH 0.3.0-rc.2)

- Install location: npm global install (current verification environment is `<DSH install dir>`), about 300 `@deepseek-ai/*` runtime packages.
- The current verification environment's `web` profile stacks 11 bundles, 7 community plugins, and 4 MCP servers (godot / minecraft_dev / kinocut / memcore).
- Observed in this session: the system prompt permanently carries about **115 tool definitions** (37 kernel + 10 plugins + 68 MCP), plus **21 skill summaries** permanently resident. A large number of schemas are unrelated to the task at hand; this is a real context tax.
- In the "known limitations" of official package READMEs, many autonomy-related entries are marked "deferred / undecided / uncommitted". This design treats them as requirement inputs, not as accusations of defects.

### 2.2 Problems to Solve (by priority)

| ID | Problem | Evidence highlights |
|---|---|---|
| P1 | Currently a turn-level agent, not mission-level | Goal is limited to the same session; after resume/fork it requires manual re-authorization; no independent evaluator, only a round limit; Ralph/Workflow are foreground-only, with no checkpoints and no budget; Jobs are process-local; workspace diff only lives inside the Host process |
| P2 | Multi-agent "can run but can't be managed" | Agent Team is single-process, write scope is only a hint, no worktree/merge/lock, owner is not auto-released; Fork is a static snapshot; Workflow does not retry on failure |
| P3 | Context is lossy and expensive | Compaction only keeps summary text and cannot shrink the system prompt/tools/prefix; TokenMeter is a 4-chars/token heuristic, officially acknowledged to underestimate CJK and JSON Schema; skills have a full catalog, body has no cap and is not versioned; tool guidance residue |
| P4 | No long-term memory | Natively only session logs and experimental session search (synchronous SQLite, token recall, no continuation, no authorization); long-term memory relies on external memcore |
| P5 | Security boundary is only file writes | Sandbox does not express network/process/credentials; Windows ACL is `partial`; `web_fetch` is unapproved and can hit intranet and metadata; approvals are one-time and carry no parameters; Hooks cannot rewrite input and cannot hard-stop at the run level |
| P6 | Model economics and evaluation are missing | No automatic routing/degradation/cost ledger; retry strategy is crude (always mode retries permanent errors); no built-in trajectory scoring or regression gating, no failure→eval→skill loop |

---

## 3. Goals and Non-Goals

### 3.1 Goals (verifiable)

| ID | Goal | Acceptance criteria (at M4) |
|---|---|---|
| G1 | **Durable**: task state, budget, evidence, and checkpoints do not disappear with the process | Hard-kill the Host at any step; after restart the mission can automatically recover to a continuable state; zero loss of confirmed events |
| G2 | **Measurable**: every task has a token/cost/duration/human-intervention ledger | Any mission can export a complete cost and intervention report |
| G3 | **Evidence-driven completion** | Under default configuration, a mission entering `completed` must be accompanied by an evidence bundle that passes the acceptance criteria; "model claims completion but evaluation fails" counts toward the failure metric |
| G4 | **Governable security** | High-risk actions can be blocked by declarative policy or require approval; authorizations are memorable, scope-limited, revocable, and audited; delegated capabilities are strictly ⊆ parent |
| G5 | **Context economy** | Tool/skill definitions unrelated to the task are no longer permanently resident in full; token estimation error ≤ 3% on supported routes; context tokens for equivalent tasks are significantly lower than baseline |
| G6 | **Production-grade parallel orchestration** | Supports per-worker isolated workspaces, a task board with leases and fencing tokens, and a serial merge queue; stale workers cannot pollute results |
| G7 | **Accumulative** | Built-in eval sets can be A/B compared between vanilla DSH and Cairnline; failures can be distilled into eval cases, skills, or policy proposals |
| G8 | **Distributable** | MIT open source, npm installable, complete documentation, all-green CI, public upstream compatibility matrix |

### 3.2 Non-Goals (explicitly not doing)

- Do not fork, and do not patch the DSH kernel or install artifacts in place (opposite to existing purge-style patches; everything goes through the plugin/composition layer).
- Do not train or host models; do not provide a model gateway.
- Do not build a general container orchestration platform (K8s-style scheduling); only worker-level isolation and an optional container backend.
- Do not automatically modify its own policies or skills: the final merge of the learning loop must go through human review.
- Do not replace memcore / LLM-Wiki / existing session logs; they are pluggable adapters.
- Do not promise "exactly once" for external side effects; only promise traceable intent and definable compensation.
- Do not pursue GUI-first; headless core-first CLI/composition capabilities are first-class citizens.

---

## 4. Positioning, Naming, and Design Principles

### 4.1 Positioning

- **One sentence**: Cairnline equips DSH with a "task layer" — upgrading the agent from "answering one turn" to "taking on something with a budget, acceptance criteria, and the ability to be interrupted and resumed".
- **Relationship with DSH**: a downstream bundle. DSH handles the single-session loop, tool execution, sandbox, and approval primitives; Cairnline handles tasks, budgets, evidence, recovery, orchestration, and evaluation.
- **Relationship with existing community plugins**: memcore serves as an optional semantic memory adapter; UI and access plugins such as pilot / mobile do not conflict; the policy layer does not stack with prompt-patch-style plugins on the same responsibility.

### 4.2 Naming (finalized at M0)

- Named **Cairnline**: **cairn** (a pile of stones on a mountain path serving as a marker, representing each verifiable stopping point along the journey) + **line** (route). The meaning is "laying out a long task as a path strung together by recoverable, verifiable markers".
- Duplicate check results (2026-12-19, npm registry and GitHub public search; an engineering duplicate check, not legal advice):
  - The original working name Marathon's **`dsh-marathon` is already taken by another maintainer** (npm 0.0.2, "Marathon runs for dsh agents"), so it was abandoned; subsequently considered Longhaul (there is `pi-longhaul` and similar long-session projects), Relayline (there is a similar hand-off project), Waystation (`dsh-waystation` already exists), Longwatch, Longkeep, etc., were also abandoned due to identical names or similar domains.
  - `cairnline`, `dsh-cairnline`, and `cairnline-harness` have **no records** in the npm registry, and there are no packages under the `@cairnline` scope.
  - On GitHub, there are only 6 or fewer small personal repositories named `cairnline` (max 1 star, no same-name agent harness project); `SpringEcho/cairnline` did not exist at the time.
- Repository path: `https://github.com/SpringEcho/cairnline`; npm scope: `@cairnline/*`, registered at publish time. If the scope is squatted, fall back to the single package names `dsh-cairnline` / `cairnline-harness` (both currently free).
- A formal trademark search is left for a basic query before M1; see ADR-0001.

### 4.3 Design Principles

1. **Durable by default**: any state change that has "already been promised to the user" must be persisted before side effects are executed.
2. **Measured before powerful**: capabilities without metrics do not enter the mainline.
3. **Policy over prompts**: constraints that can be expressed and enforced as rules are not written into natural-language prompts.
4. **Evidence-based completion**: completion is a verifiable fact, not a statement by the model.
5. **Replace providers, don't fork**: only replace implementations through seams; do not modify install artifacts.
6. **Context economy**: less is more by default; retrieve on demand, load on demand, remember on demand.
7. **Upstream-friendly**: prioritize contributing general fixes acceptable upstream; keep private capabilities in downstream packages.
8. **Least privilege & attenuation**: workers, evaluators, and memory writers each get only the capabilities they need; delegation only decreases, never increases.

---

## 5. Users and Typical Scenarios

| Role | Needs |
|---|---|
| Independent developer / power user | Hand off a budgeted long task before bed, and see completion evidence or a clear blocking reason in the morning |

| Team Lead | Audit the cost, human intervention, authorization, and evidence of each task; define organization-level policies |
| Plugin Developer | Build on stable task/tool/policy extension points |
| Open Source Contributor | Clear module boundaries, locally runnable evaluations, and contribution guidelines |

**Typical Scenarios**

- S1 **Long-horizon migration**: Repository-level refactoring across dozens of files and multiple test rounds; resumable after mid-run crashes, stops when over budget.
- S2 **Parallel fixes**: One mission split into N tasks, each worker fixes in an independent worktree with evidence attached, and a merge queue integrates serially.
- S3 **Deep research**: Multi-source retrieval + cross-validation; evidence includes sources, excerpts, and scoring rationale.
- S4 **Scheduled inspection**: A schedule triggers a read-only inspection mission; outputs structured reports and anomaly evidence without writing business data.
- S5 **Controlled automation**: Tasks requiring external requests or remote state changes are executed through policy approval and an Effect Ledger.

---

## 6. Glossary

| Term | Meaning |
|---|---|
| Mission | A persistent unit of work assigned by the user: objective, acceptance criteria, budget, policy, state, artifacts |
| Plan | The task DAG of a Mission (may be user-provided or model-proposed, effective after acceptance) |
| Task | A node in the Plan: a goal, dependencies, deliverables, budget share, maximum attempts |
| Attempt | One execution attempt of a Task; failed retries produce a new Attempt, and old Attempts are never rewritten |
| Run | A runtime execution instance within a Host process; after recovery it is a new Run |
| Worker | An agent instance executing an Attempt (in-process subagent / subprocess / container), holding a workspace and lease |
| Lease | Ownership lease of a task, with TTL, heartbeat, and a monotonically increasing fencing epoch |
| Checkpoint | A recoverable point: session seq, workspace commit, artifact references, budget snapshot, plan snapshot |
| Evidence | Verifiable evidence: command output, test reports, file hashes, screenshots, review rationale |
| Evaluator | Independent evaluator: deterministic checks, LLM judge, or human sign-off |
| Budget | Budget buckets: token in/out, currency, wall clock, tool call count, round count |
| Policy / Grant | Declarative rules and time-limited grants (scope, count, parameter digest) |
| Effect | An action with external side effects (remote writes, messages, payments) and its ledger record |
| Handoff | A structured handoff brief written at the end of an Attempt for the next attempt |

---

## 7. Overall Architecture

### 7.1 Layers

```
┌─────────────────────────────────────────────────────────────────────┐
│ L2 Experience Layer   Web Panel (Mission Board / Budget / Evidence / Grants / Memory) · CLI │
├─────────────────────────────────────────────────────────────────────┤
│ L1 Cairnline (Harness+ overlay layer, all as DSH plugins / bundles)     │
│  ┌──────────────┐ ┌──────────────┐ ┌───────────────┐ ┌────────────┐ │
│  │ Mission      │ │ Orchestrator │ │ Context &     │ │ Policy &   │ │
│  │ Runtime      │ │ (Durable WF, │ │ Memory        │ │ Security   │ │
│  │ + Budget +   │ │  Task Board, │ │ (Token,       │ │ (Rules,    │ │
│  │ Evaluator    │ │  Workers,    │ │  Compiler,    │ │  Grants,   │ │
│  │ + Recovery   │ │  Merge Queue)│ │  Checkpoint,  │ │  Broker,   │ │
│  │              │ │              │ │  Memory)      │ │  Guards)   │ │
│  └──────────────┘ └──────────────┘ └───────────────┘ └────────────┘ │
│  ┌──────────────────────────┐ ┌───────────────────────────────────┐ │
│  │ Eval / Observability     │ │ Store (Event Log + Projections + Artifacts) │ │
│  └──────────────────────────┘ └───────────────────────────────────┘ │
├─────────────────────────────────────────────────────────────────────┤
│ L0 DSH Kernel (unmodified)                                             │
│  Cordis · Session log · AgentLoop · Tools pipeline · SystemPrompt     │
│  ctx.llm ctx.tools ctx.fs ctx.shell ctx.sandbox ctx.approval          │
│  ctx.goals ctx.subagents ctx.jobs ctx.schedule ctx.compaction         │
│  ctx.tokenMeter ctx.sessionQuery ctx.web …                           │
└─────────────────────────────────────────────────────────────────────┘
```

### 7.2 Runtime Topology

- **Single-machine first**: The Cairnline bundle is loaded within one Host process; state is stored in `$DSH_HOME/cairnline/` (the event log is the source of truth, SQLite is a derived projection, and artifact content is stored content-addressed).
- **Coordinator mode**: The mission's coordination session (lead) handles planning and scheduling; workers are DSH subagents (or external executions), each with its own session and workspace.
- **Single writer**: Each mission has only one leader at any given time (file lock / lease); event appends and state transitions are serialized within the leader. Other processes and clients only read projections.
- **Optional container backend**: Tasks with high isolation requirements place workers in containers (later milestone); the default desktop scenario uses git worktree / directory snapshots.
- **No server dependency**: Zero external services by default; team sharing, telemetry export, etc. are optional adapters.

### 7.3 Package Plan

All package names are planned under the `@cairnline/*` scope (registered upon release). Each package is a DSH plugin or pure library, composed via `insert` in `cordis.patch.yml`; a `bundle` package is included to complete assembly.

| Package | Responsibility | DSH Extension Points Used | Milestone |
|---|---|---|---|
| `core` | Domain types, event schemas, state machines, invariant validation, error codes | Pure library | M1 |
| `store` | Mission event log (JSONL), SQLite projections, migrations, leases and locks, artifact repository | None (Host-side service) | M1 |
| `budget` | Reservation/settlement ledger, price tables, circuit breakers and degradation policies | `agent/pre-step`, LLM adapter wrapper, `tools/execute` wrapping | M1 |
| `context` | Precise metering provider, context compiler, progressive disclosure of tools/skills, structured compaction backend | `ctx.tokenMeter`, `ctx.systemPrompt`, `ctx.tools`, `ctx.compaction`, `ctx.skill` providers | M1→M2 |
| `policy` | Rule engine, grants and revocation, approval enhancement, credential broker, SSRF protection, delegation attenuation | `tools/pre-execute`, monotonic guards, `ctx.approval`, `ctx.web`, `ctx.userQuestions` | M1 |
| `eval` | Task fixtures, scoring, metrics, replay, A/B reports | `dsh-testkit`, `dsh-llm-replay`, `ctx.sessionQuery` | M1 (minimal)→M4 |
| `mission` | Mission service, Plan, evaluator orchestration, recovery, resume driver | `ctx.goals` extension, `agent/*` events, `ctx.tools`, `ctx.schedule` | M2 |
| `orchestrator` | Durable workflow engine, task board, leases, retries, Handoff | `ctx.subagents` provider, `ctx.jobs` persistence provider, `ctx.schedule` | M2→M3 |
| `workers` | worktree/container workspace providers, merge queue, conflict tasks | experimental worktree, `ctx.sandbox`, `ctx.subprocess` | M3 |
| `memory` | Memory service, local adapter, memcore bridge | `ctx.tools`, compaction, `ctx.sessionQuery` | M3 |
| `ui` | Client panels (board, budget, evidence, grants, memory, evaluation) | DSH Web client slots | Progressive from M2 |
| `bundle` | Composition patch, default policies and configuration, compatibility probing | `dsh` bundle manifest | M1 |

> Note: M1 does not require all packages to exist simultaneously; `core/store/budget/context/policy/eval/bundle` is the "quick win" subset and can be released independently as alpha.

---

## 8. Core Data Model and Invariants

### 8.1 Entities

| Entity | Key Fields (Conceptual) |
|---|---|
| Mission | id, revision, objective, acceptance[], budget, policyRef, phase, planRef, createdAt, deadline?, labels |
| AcceptanceCriterion | id, kind (deterministic / judge / human), spec, required |
| Plan | id, version, tasks[], edges[], source (user / model-proposed), acceptedBy |
| Task | id, missionId, deps[], goal, deliverableSchema?, budgetShare, maxAttempts, status, ownerAttempt? |

| Attempt | id, taskId, workerId, sessionId, status, startedAt, endedAt, exitReason, usage, checkpointRef?, handoff? |
| Worker | id, kind (in-process / subprocess / container), modelRoute, workspaceRef, capabilities[] |
| Lease | taskId, workerId, epoch (fencing token), expiresAt, lastHeartbeatAt |
| Checkpoint | id, missionId, taskId?, sessionId+seq, workspaceCommit, artifactRefs[], budgetSnapshot, planVersion, createdAt |
| EvidenceItem | id, kind, contentRef, sha256, producedBy, createdAt, criterionId? |
| Evaluation | id, missionId, criterionId, verdict (pass/fail/uncertain), evidenceIds[], evaluator, rationale, createdAt |
| BudgetAccount | scope (mission/task/attempt), limits{}, reserved, settled, currency, updatedAt |
| EffectRecord | id, missionId, attemptId, tool, argsDigest, idempotencyKey, status (intent/committed/failed/unknown), externalRef?, compensator? |
| PolicyRule | id, matcher{tool?, args?}, decision (allow/ask/deny), obligations[], priority, source |
| Grant | id, subject, ruleRef, scope, usesLeft?, expiresAt?, issuedBy, reason, revokedAt? |
| MemoryRecord | id, scope, kind, content, refs[], source, confidence, importance, createdAt, lastUsedAt, expiresAt? |
| EvalCase / EvalRun | fixture definition / run configuration, results, metrics, diff against baseline |

### 8.2 State Machines

**Mission**

```
draft ──arm──▶ ready ──start──▶ running ──all tasks done──▶ verifying ──pass──▶ completed
                  ▲                 │  ▲                        │
                  │                 ▼  │                        └─fail (reworkable)─▶ running
                  │              paused ◀── human ──▶ (resume)
                  │                 │
                  │                 ├─▶ blocked (reason code: needs-human / budget-exhausted / evaluator-budget-exhausted /
                  │                 │              policy-denied / dependency-failed / evaluator-unavailable / isolation-unavailable)
                  │                 │
                  └─────────────────┴─▶ cancelled (terminal) / failed (terminal, retries exhausted)
```

- `completed` can only be triggered by evaluation aggregation (all required criteria are pass, or there is a manually signed override record).
- `blocked(reason)` preserves full context and can be resumed by a human or policy; resumption is a new revision.
- Every transition carries `expectedRevision` for CAS; duplicate/stale transitions are rejected and recorded.

**Task**: `pending → ready → claimed(running) → submitted → verifying → done | failed | superseded`; `blocked` and `cancelled` are side paths. A failed retry produces a new Attempt; the old Attempt is read-only.

**Attempt**: `starting → active → (submitted | failed | cancelled | orphaned) → settled`. `orphaned` is the recoverer's determination for a lost lease.

### 8.3 Invariants

1. **Single writer**: A mission has only one leader at a time; all events are appended by the leader within a lock.
2. **Write before acting**: Any action that changes the external world first records `effect.intent`; any promised state is persisted before replying to the caller.
3. **Budget conservation**: For any account, `settled + reserved ≤ limit` (hard cap); a reservation can only be settled or released once.
4. **Sufficient evidence**: `Evaluation(pass)` must reference at least one existing Evidence with a matching hash; `completed` must reference all required Evaluations.
5. **Fencing**: Task submission must carry an `epoch` consistent with the current lease; submissions from old workers after preemption are always rejected.
6. **Capability attenuation**: A child worker's authorization set ⊆ the parent's; evaluators are read-only by default.
7. **Valid references**: The session seq, workspace commit, and artifact hashes referenced by a Checkpoint must be resolvable at recovery time; otherwise mark `corrupt` and block rather than guess.
8. **Immutable events**: Events are append-only; corrections are expressed through new events; projections can be rebuilt from the event log at any time.

---

## 9. Component Design

### 9.1 Mission Runtime

**Responsibilities**: Define and edit missions, compile Plans, schedule Rounds, coordinate evaluation, recover.

- **Mission service**: Create/edit/arm/pause/resume/cancel; state machine and CAS; external events (in-process notifications similar to DSH `goal/changed` + durable events).
- **Planning**: The user can provide a Plan directly; or the coordinator produces `plan.proposed` after read-only exploration, which is written to `plan.accepted` after acceptance (policy may require human confirmation). Plans are versioned; mid-task changes are appended as a new version, and started Attempts record the version they are based on.
- **Continuation driver**: Advances only when the mission is `running`, not blocked, budget not exhausted, and no human input pending; when to wait for descendants to finish is reported by the orchestrator. Differences from the DSH goal driver: externalized state, recoverable across processes, blockable by policy and evaluators, has a budget.
- **Recovery entry point**: See 10.2.
- **Human-in-the-loop**: When human input is needed, generate an explicit question (reusing the userQuestions shape) with context, options, and timeout policy; must not block silently.

### 9.2 Budget & Effect Ledger

**Budget buckets**: `tokensIn`, `tokensOut`, `costMicros` (default USD×1e6, other currencies configurable), `wallMs`, `toolCalls`, `rounds`. Scopes: mission / task / attempt.

**Reserve–settle protocol**

1. Before admission, call `reserve(scope, estimate)`; the estimate takes the request's maximum output + prompt tokens (prefer exact tokenizer) + tool call pre-charge.
2. If insufficient, reject admission: return structured `BUDGET_EXHAUSTED`, and the runtime sets the mission to `blocked(reason=budget-exhausted)` or degrades according to policy (only when policy explicitly allows route degradation).
3. After completion, `settle(actualUsage)`; provider usage takes precedence (distinguishing cache-hit pricing); if no usage is available, settle the estimate and mark `approx`.
4. Lease expiry/crash: unsettled reservations past the grace period are released; incomplete calls are counted as "unknown" and explained in a reconciliation event.
5. Users raising limits only via an explicit `budget.limit_changed` event, which policy may require second confirmation for.

- **Price table**: Configure input/output/cache prices per provider+model, with effective dates and versions; price changes do not affect historical accounts.
- **Circuit breaker**: By default, an 80% soft threshold sends a notification; 100% is a hard stop. Never silently continue over budget.
- **Wall clock**: When the mission `deadline` or wallMs is reached, cancel the current execution and enter blocked.
- **Concurrency correctness**: Parallel workers sharing a mission account rely on reservations to prevent overselling.
- **Evaluation budget attribution (M0 decision, ADR-0005)**: Within the mission total budget, set up two protective sub-accounts—**execution (default 85%)** and **evaluation (default 15%, configurable)**. Execution costs such as worker calls, tools, and compilation are charged to the execution sub-account; deterministic check consumption and judge model calls are charged to the evaluation sub-account; both roll up to the mission total. When the evaluation sub-account is exhausted, the mission is set to `blocked(reason=evaluator-budget-exhausted)`; the execution side must not divert the evaluation sub-account, and humans can explicitly adjust the ratio or add quota (recorded as `budget.limit_changed`). This prevents evaluation costs from crowding out work budget and ensures that "verifying to the last step" does not fail because the execution side burned through the budget.

**Effect Ledger**

- Tools declare a `sideEffect` level (none / idempotent / non-idempotent) and an optional `compensator`.
- Before a call, write `effect.intent` (including idempotency key = attemptId + toolCallId, argument digest); after success, write `effect.committed`.
- On recovery, when encountering a pending intent: idempotent tools may be retried; non-idempotent tools are **not automatically retried**, marked `unknown`, and enter human/verifier inspection, or execute compensation.
- Semantic honesty: Do not promise exactly-once to external systems; promise "traceable, decidable, compensable".

### 9.3 Durable Orchestration

**Durable workflow engine**

- Input: Plan (DAG). Each node is a Task; node execution = start Attempt → wait for settlement → evaluate.
- Every state change writes an event first, then triggers the next step; node completion writes a checkpoint (Attempt output + evidence + handoff + budget).

- **Failure classification**: `transient` (network, rate limiting, temporary worker failure) retries automatically; `permanent` (constraint conflict, unsatisfiable) fails directly and propagates upward; `verification-failed` reworks (opens a new Attempt within maxAttempts carrying failure evidence); `unknown` is handled conservatively.
- **Retry**: exponential backoff + jitter, with a cap; each retry is a brand-new Attempt, with context rebuilt from the Handoff brief + checkpoints, without re-consuming the full text of old conversations.
- **Handoff brief**: machine-generated "completed / not completed / key decisions / evidence references / next-step suggestions / known pitfalls", derived from the previous Attempt's checkpoints and evidence; the model may supplement it, and the evaluator may validate it.
- **Nesting**: sub-DAGs are available within a task (configurable depth limit); saving and reusing workflow templates comes after 1.0.
- **Cancellation propagation**: cancel mission → cancel in-progress Attempt → release lease and workspace, retaining committed evidence.
- **Heterogeneous workers (M0 decision, ADR-0006)**: workers are not limited to subagents within DSH. The `WorkerAdapter` abstraction plugs external agent backends in as black-box workers—ACP, Codex CLI, Claude Code CLI, other agent harnesses (via ACP / CLI / HTTP). One Attempt corresponds to one bounded execution of an external backend; the adapter declares capabilities (cancellation, structured output, approval passthrough, isolation method, max turns), and where capabilities are missing it falls back per the degradation contract; cross-Attempt continuity is guaranteed by Cairnline's Handoff + workspace checkpoints rather than relying on the external backend's internal session structure. External workers are likewise subject to leases and fencing, budgets (preferring usage reported by their backend, otherwise estimating and marking `approx`), the effect ledger, and evaluator constraints. The in-process DSH subagent is the most feature-complete reference implementation, not the only backend.

**Task board and leases**

- Task state and owner are stored in the store; claiming is CAS.
- Lease: default TTL 120s, heartbeat 30s (configurable); heartbeat failure beyond threshold → reclaimer reclaims; each reclaim does `epoch+1`.
- Fencing: workers must carry the epoch when submitting results, writing task state, and entering the merge queue; the store rejects stale epochs.
- Display: the `list_agents`-style snapshot is upgraded in Cairnline to a stable paginated interface with state, owning task, and token.

**Merge queue**

- Serial integration: after a worker finishes, it commits on a branch in the isolated workspace → the merge queue rebases/merges onto the integration branch (or Mission branch) → triggers deterministic checks (build/test) → moves the ref only if they pass.
- Conflicts are handled by a "conflict resolution" task with a bounded budget; if it cannot be resolved automatically, it escalates to a human question with a conflict list attached.
- Merge results are linked to evidence; rejected commits retain evidence and explanation.

### 9.4 Isolation and Workspaces

| Backend | Usage | Applicable to | Notes |
|---|---|---|---|
| worktree | Each Task/Attempt creates a worktree and branch from the integration branch | git repositories, local | Reuses the DSH experimental worktree approach; **on Windows its git directory write authorization is restricted and must be explicitly handled by Cairnline policy or switched to the container backend** |
| snapshot directory | Non-git workspaces: initial snapshot + incremental change log | Projects without git | Only for baseline isolation and diff, does not provide branch merging |
| container (**mandatory in M3**) | One container per worker, mounting a workspace copy | Default strong-isolation backend, untrusted code | **One of the M3 exit conditions (ADR-0004)**: container runtime bootstrap, image/rootfs templates, launcher and verification manifest are **installed inside Cairnline's own directory** (e.g. `$DSH_HOME/cairnline/runtime/`), not assuming "user has Docker preinstalled globally"; if the platform does not support it, explicitly `blocked`, no silent degradation |
| in-place (explicit) | Execute directly in the session directory | Read-only inspection, explicit user request | Requires policy permission; no parallel writes |

- **Strong isolation delivered with the installer (M0 decision)**: from M3, container is a mandatory backend and becomes the default isolation path for untrusted code; worktree / snapshot are only degradations explicitly permitted by policy. The installer verifies runtime and template hashes; upgrades are released in the same version as the plugin.
- **Artifact store**: content-addressed (sha256), storing evidence, patches, reports, large outputs; events only reference hashes. Retention period and size quota are configurable, with configurable expiry cleanup (solving DSH's append-only log problem, but only cleaning up Cairnline's own artifacts).
- **Workspace reclamation**: the lease is released when the Attempt ends; worktrees can be cleaned up after archiving; branches and commits are retained.

### 9.5 Context Compiler & Token Accounting

**Exact metering**

- Provide `TokenizerAdapter` (per provider+model): prefer the model's built-in counting/tokenization; when unavailable, use a redistributable tokenizer adapter; when still unavailable, fall back to heuristics and explicitly mark "approx".
- Calibration set: CJK paragraphs, JSON Schema, code, mixed conversation samples; target: error ≤ 3% for supported routes, error ≤ 10% for all routes.
- Images, cache reads/writes, and tool schema structural overhead are priced separately; budgets and circuit breakers use the same accounting basis.

**Context compiler** (provides deterministic assembly at the `system-prompt/assemble` and `agent/pre-step` stages)

1. **Collect candidates**: static system core, policy summary, task brief, Plan/Task state, Handoff, retrieved memories, candidate skills, candidate tool schemas, recent verbatim text.
2. **Score**: rank by role, task phase, relevance (keywords + vectors), freshness, source trustworthiness.
3. **Allocate budget**: by default static region ≤ 40%, dynamic region ≤ 40%, reserved headroom ≥ 20% (configurable by model window and policy); each section has upper and lower bounds.
4. **Stable ordering for caching**: most stable prefix first (system core, policy, resident tools) → semi-stable (task brief, Plan) → volatile (retrieved memories, tool returns, recent verbatim text) last.
5. **Render and audit**: record each section's inclusion reason, token estimate, and version for replay and tuning.

**Progressive disclosure**

- **Tools**: by default only register the "core toolset" (files, shell, tasks, ask-human, evaluation-related); other tools are retrieved via a compact index (name + one-line purpose + tags), and their full schema is injected only after a hit. If a source (e.g. MCP) does not support lazy loading, use a single gateway tool or PTC registry to carry its sub-calls, retaining call records. Target: reduce resident tool definitions in unrelated sessions from 115 to ≤ 45.
- **Skills**: the catalog keeps only name + one-sentence description + tags; the body is loaded on demand, cached and versioned by content hash; the model is notified of invalidation when the body changes; the body size cap is configurable.
- **Memory**: retrieved snippets go into the dynamic region, default cap ≤ 10% of the window.

**Structured Compaction backend** (implements the DSH `CompactionEngine` seam, replacing the default `compaction-basic`)

- Trigger conditions follow token metering and pressure thresholds; what is replaced is "what to summarize".
- Output = **model-written structured handoff** (goals, constraints, completed, pending, decisions and rationale, file/command state, next steps, pitfalls) + **machine-derived facts** (workspace diff stat, latest test results, task board state, budget balance) + **evidence references** (seq, artifact hashes).
- Retention policy: the recent tail is kept verbatim; earlier content keeps only checkpoints and retrievable references (the model can retrieve original text by seq via a session query tool).
- Continues to satisfy DSH's pairing boundary, stable surface validation, reduction verification, and transaction marker-pair constraints.
- Cache impact: a checkpoint invalidates the prefix after it; the compiler places volatile content later to reduce invalidation frequency.

### 9.6 Memory Service

- **Unified seam**: `remember / recall / forget / consolidate`, decoupled from specific storage.
- **Record model**: scope (mission / project / global), kind (episodic / semantic / procedural / preference), content+summary, refs, source, confidence, importance, timestamp, optional expiry. **Credentials, secrets, and one-time tokens are never stored**; sensitive-information detection and rejection are performed before writing.
- **Write pipeline**: candidate extraction (explicit tool calls preferred; automatic extraction is conservative by default and must mark its source) → redaction check → deduplication (hash + nearest neighbor) → conflict detection (coexisting different assertions on the same topic are marked as conflicting) → persist → optional human review (required by default only for the global scope).
- **Retrieval**: hybrid (keyword BM25 + vector + recency + importance) + scope filtering + budget truncation; returns with source references so the model can trace back to the original text.
- **Embedding and retrieval (M0 decision, ADR-0003)**: **bundles a small local embedding model by default**—multilingual (Chinese-English priority), quantized, offline, distributed with the installer, not dependent on network or user-supplied keys; combined with SQLite FTS5 for hybrid recall (vector index via sqlite-vec or an equivalent local solution). **Also supports external embedding API adapters** (OpenAI-compatible, etc., with configurable endpoint/model/dimension), switchable by configuration; external keys are managed by the credential proxy and never enter prompts. The specific local model is confirmed by benchmarks in M3 and its license review results recorded. Also provides a memcore bridge and read-only export for evaluation.
- **Maintenance**: decay, merge, forget (supports deletion by scope/source), export/import; all deletions leave an audit trail (without retaining content).

### 9.7 Policy, Approvals & Security

**Decision model**: `allow | ask | deny`, with `obligations` (e.g. "run in workspace-write sandbox", "redact credentials", "read-only"). Rule matching: tool name, argument predicates (path prefix, domain, command pattern, target host), context (mission, task type, worker role, risk level).

**Default policy baseline (delivered with the bundle, overridable)**

- Evaluators and session reviewers are read-only; they cannot write files or initiate external writes.
- Workers must not push to protected branches; merging can only go through the merge queue.
- `web_fetch` rejects loopback, private address ranges, link-local, and cloud metadata addresses; redirects are validated hop by hop; DNS resolution results participate in the decision (mitigating DNS rebinding).
- Any request to write to system directories, credential stores, or SSH key directories is always ask or deny.
- Secrets appear only on the host side and never enter prompts, logs, or evidence.

**Grants**

- Approval enhancement: requests carry tool name, argument summary (human-readable key points + hash), risk explanation, and impact scope; responses support "remember this class of arguments within this mission" in addition to allowed-once.
- Grant = rule + scope (mission/task/attempt) + count + expiry + issuer + reason; matching is by argument summary, and different arguments still require new approval.
- Enumerable and revocable; revocation takes effect immediately and writes an audit event; remains valid after recovery (unlike DSH's pending approvals which are in-process only).

**Delegation attenuation**: child workers receive a subset of the parent's capabilities; required capabilities (file write scope, network domains, toolset, credential references) are explicitly declared at creation; out-of-scope requests go to `ask` or are directly `deny`ed. Changes to the root's capabilities are not automatically propagated downward.

**Credential proxy**: tools declare required credential references; the host resolves them at the call boundary and injects them at the last step, exposing only placeholder names or short-lived tokens to the model and subprocess environment; logs, prompts, and evidence outputs undergo secret scanning and redaction.

**Hook enhancements**: Provide "auditable input rewriting" on top of `tools/pre-execute` (rewrite results are logged before execution, so what is presented matches what actually happens) and run-level hard stops; support command/http/embedded prompt forms. A compatibility bridge with Claude Code/Codex hooks is provided as an optional package.

**Threat model (summary)**

| Threat | Scenario | Mitigation |
|---|---|---|
| Prompt injection | Repository content/web page instructions cause the model to leak credentials or exceed authority | Policy denies high-risk actions, credentials are not exposed, evaluator is read-only, provenance labeling, network egress allowlist |
| Unauthorized file writes | Workers write outside the workspace | Workspace isolation + path policy + sandbox backend; additional write roots are granted only for explicit paths |
| Data exfiltration | web_fetch / subprocesses carry data out | Egress allowlist, deny intranet and metadata, sensitive content detection, auditing |
| Supply chain | Dependencies/plugins/releases are poisoned | Lockfiles, dependency license and provenance review, npm provenance, maintainer 2FA, reproducible releases, plugin capability manifests |
| Runaway cost | Loops/parallel workers burn money | Reservation ledger, hard caps, turn/wall-clock limits, anomaly detection |
| Result contamination | Stale workers submit or conflict with the main branch | Leases + fencing tokens + merge queue gate |
| Evaluator capture | The subject under review also writes evaluation evidence | Evaluator has an independent context and read-only permissions; evidence hashes; key decisions are sampled for human review |
| False sense of security | Treating Cairnline as a kernel sandbox | Documentation explicitly states residual risk; container backend recommended for untrusted code |

**Explicit limitations**: Cairnline does not provide kernel-level isolation; its strength depends on the selected DSH sandbox/process backend. On Windows, file policy is still `partial`; network and process constraints rely on this layer's guards and the container backend, and are not all intercepted.

### 9.8 Eval, Observability & Learning

**Metrics** (both per-task and aggregate levels)

**Evaluator and model policy (finalized in M0, ADR-0005)**

- **Separate by default**: The evaluator uses an independent provider / model configuration (`evaluator.route`), unrelated to the execution worker model; rubric / judge is isolated from the execution context to avoid "grading one's own homework."
- **Can be unified manually**: Setting `evaluator.mode: unified` lets the evaluator use the same model as execution; this choice is recorded in mission metadata and the evaluation report to ensure reproducibility and comparability. `separate` remains the default.
- **Read-only and attribution**: The evaluator has no write tools by default and can only read the workspace, evidence, and task context; evaluation costs are recorded in an evaluation sub-account within the mission (see 9.2).

| Metric | Definition |
|---|---|
| Task success rate | Missions passing all required criteria / total missions |
| False completion rate | Proportion of cases where the model claims completion but evaluation fails |
| Crash recovery rate | Proportion that can automatically recover to completion/clear blockage after a hard kill; recovery time |
| Human intervention | Number of human messages, approvals, and escalations per task |
| Cost | Token and monetary cost per completed task; ratio relative to vanilla DSH |
| Context efficiency | Prompt tokens per step, resident tool definition size, number of compactions, checkpoint information retention rate |
| Reliability | Tool error rate, retry count, duplicate side-effect count, lease preemption count |
| Throughput | Number of parallel tasks, serial segment (merge queue) time |
| Security | Policy denial/approval pass rate, unauthorized attempts, number of sensitive information leak detections |

**Eval harness**

- Fixtures: task description + initial workspace (git repository template) + acceptance criteria + budget + expected security constraints; run in an isolated directory, with no network access or only mock connections.
- Scoring: deterministic checks are primary; LLM judge must use a fixed model version and record rationale; the same task can be repeated multiple times to estimate stability.
- Comparison: run vanilla DSH and Cairnline (each configuration profile) on the same fixtures and output a difference report; CI uses thresholds as regression gates.
- Replay: use `dsh-llm-replay` for recordable streams; session logs and session queries are used for post-hoc attribution.

**Learning loop**

Failure → classification (spec misunderstanding / plan defect / tool misuse / context loss / policy block / evaluation ambiguity) → generate proposal (new eval case, skill draft, policy rule, context allocation adjustment) → human review → PR merge → re-evaluate. Not automatically effective by default; all proposals carry evidence and the version of the modified object.

### 9.9 Web panel (thin)

- Mission board: stages, plan DAG, task board, leases/workers, recovery events.
- Budget: real-time balance, ledger transactions, over-limit reasons.
- Evidence and evaluation: display evidence, scores, and hashes by acceptance criterion.
- Authorization: pending approvals, active Grants, history; one-click revocation.
- Memory and evaluation: browse/delete memory entries; evaluation reports and trends.
- Implemented as a client slot plugin; core capabilities (including approvals) remain available via CLI/text questions when the UI is unavailable.

---

## 10. Key flows

### 10.1 Normal path

1. The user (or schedule) creates a Mission: goal, acceptance criteria, budget, policy (may inherit defaults).
2. Arm → coordinator produces or accepts Plan → `running`.
3. The orchestrator claims ready tasks according to the DAG → assigns workers and workspaces → leases are persisted.
4. Workers run (DSH sessions); budget is reserved/settled per call; context is assembled by the compiler; high-risk actions go through policy.
5. Workers submit: handoff brief + workspace commit + evidence → enter verification.
6. The evaluator runs deterministic checks/review according to criteria → writes Evaluation and Evidence.
7. All tasks done and aggregate pass → `completed`; the user sees the report. Any failure along the way is handled by classification per 9.3.

### 10.2 Crash recovery

1. Host restarts; Cairnline scans unterminated missions and acquires the leader lock.
2. Rebuild projections from the event log and reconcile with SQLite; validate checkpoint references.
3. Reclaim expired leases: related Attempts are marked `orphaned`, and the corresponding Task returns to ready (subject to maxAttempts).
4. Effect sweep: pending intents are decided as retryable / marked unknown / compensated based on idempotency; unknowns enter human questions.
5. Budget reconciliation: release expired reservations and record reconciliation events.
6. Generate a "recovery brief" (what happened, current state, pending effects, next steps), resume with a new Attempt or set `blocked(needs-human)` explaining the required input.
7. Record `mission.recovered` throughout (including recovery time and reason) for metrics use.

### 10.3 Budget overrun / model unavailable

- Hard cap hit: immediately reject new admissions; cancel in-flight calls; mission → `blocked(budget-exhausted)`, preserving the scene and an exportable ledger.
- Soft threshold hit: notify; switch to a cheaper route only if policy allows (record the switch event and re-meter the new route).
- Provider unavailable: transient retries (bounded) → after exhaustion, switch if a fallback route is configured and policy allows, otherwise `blocked`; never silently retry indefinitely (fixing the issue with DSH always mode).
- Summary/evaluation model unavailable: fail explicitly upward, do not conclude with "looks complete."

### 10.4 Multi-worker parallelism and merging

- The integration branch serves as the baseline; N workers each have their own worktree branch.
- Completion order → merge queue rebases one by one → deterministic checks → advance if passed; on failure, roll back that merge and return the reason as evidence for rework.
- Conflict → generate a conflict resolution task (limited budget, can only read conflicting files) → return to the queue on success, otherwise human intervention.
- Subsequent submissions from preempted old workers are rejected by fencing, and their workspaces are retained for forensics or reuse.

### 10.5 Context pressure

- Metering approaches threshold → first invoke deterministic trimming (oversized tool results) → still over → structured checkpoint replaces the oldest balanced range → validate reduction → continue.
- System prompt and tool area are also included in budget allocation; if indivisible units still exceed the limit, explicitly report "need a larger-window model or increase budget" rather than retrying indefinitely.

### 10.6 Dangerous operations and authorization

1. Tool call enters `tools/pre-execute` → policy match → allow / ask / deny.
2. ask: generate an enhanced approval request (parameter highlights, reason, scope, optional "remember for this mission").
3. Approved → write Grant and audit event → allow this call (and subsequent calls matching the Grant).
4. Delegation: when a child worker calls, match "subset capability + parent Grant + child additional constraints"; do not automatically expand.
5. Grant expired/exhausted/revoked → return to ask or deny.

---

## 11. Integration contract with DSH

### 11.1 Extension points used (replace rather than patch)

| Requirement | DSH mechanism | Cairnline approach |
|---|---|---|
| Logging | Session events | Record task-domain facts in its own event log; reference `sessionId + seq`, do not copy conversations |
| Intercept tools | `tools/pre-execute` waterfall + monotonic guards | Policy decisions, ledger pre-deduction, effect intent |
| Wrap execution | `tools/execute` | Billing, timeouts, tool call counting |
| Before step | `agent/pre-step`, `agent/request` | Budget admission, context compiler injection |
| End of step/turn | `agent/turn-stopping`, `agent/error` | Turn budget circuit breaker, recovery checkpoint |
| Compaction | `ctx.compaction` backend interface | Structured checkpoint backend (replaces basic backend) |
| Metering | `ctx.tokenMeter` | Register an exact tokenizer provider |
| System prompt | `ctx.systemPrompt` sections | Policy summary, task brief, skill catalog (compact) |
| Tool registration | `ctx.tools` | Core set + index; deferred loading carried by the seam's `deferLoading` / PTC |
| Skills | skill provider interface | Compact catalog, on-demand body, versioned |
| Long-task resumption | `ctx.goals` + events | External Mission state machine; may reuse Goal state vocabulary |
| Subagents | `ctx.subagents.registerProvider` | Worker provider (in-process / subprocess / container), capacity and naming reused |
| Background jobs | `ctx.jobs` | Register a persistent provider (addressing the gap versus in-process `jobs-local`) |
| Scheduling | `ctx.schedule`, `ctx.tools` (schedule_*) | Mission templated scheduling; read-only inspection default policy |
| Approval | `ctx.approval` / `ctx.userQuestions` | Enhanced request content, Grant storage and revocation (add a recording layer on top of existing seams) |
| Sandbox | `ctx.sandbox` / `ctx.subprocess` / `ctx.fs` | Select backend; policy and guards |
| Networking | `ctx.web` provider/tools | Egress policy, SSRF protection, auditing |
| UI | client slots | Panels and boards |

### 11.2 Compatibility strategy

- **Version pinning**: Each release declares the verified DSH version range (`engines.dsh`, etc.); during rc, verify against exact versions, and after stabilization relax to a compatible range and maintain a matrix.

- **Feature detection first**: Check whether required seams exist and their versions at startup; if missing, explicitly degrade or refuse to load rather than crashing at runtime.
- **Zero in-place modification**: Do not touch the installation directory, do not modify `node_modules`, do not patch published files. Existing purge-type patches are managed by users themselves; the prerequisite for Cairnline to coexist with them is non-overlapping responsibilities (purge manages instruction authority, Cairnline manages policy execution).
- **CI smoke tests**: `windows-latest` + `ubuntu-latest`; at minimum cover "install latest rc / latest stable + enable bundle + run minimal mission fixture".
- **Configuration**: bundle provides defaults; users override in profile `cordis.patch.yml`; configuration schema is versioned with migrations provided.

### 11.3 Terminology Alignment

Reuse existing DSH vocabulary: Session, Turn, Step, ToolStep, Agent, Subagent, Goal, Approval, Sandbox, Compaction, Waterfall, Monotonic guard. Cairnline's new vocabulary (Mission, Plan, Task, Attempt, Worker, Lease, Checkpoint, Evidence, Grant, Effect) maintains a single meaning throughout the documentation.

---

## 12. Non-Functional Requirements

| Category | Requirement |
|---|---|
| Durability | Events confirmed to callers are not lost after a crash (persist first, then confirm); RTO: typical single-machine mission completes reconciliation and reports status within 30s after restart; RPO: 0 (confirmed events) |
| Performance overhead | Orchestration/ledger overhead is negligible relative to model latency; per-step context compilation additional latency target < 50ms; ledger writes batched + fsync amortized |
| Scale (single machine) | Pagination usable for single mission with ≥ 500 tasks; default concurrent workers ≤ 8 (consistent with DSH subagent capacity, configurable); event reconstruction usable at 100k scale |
| Portability | Windows first-class citizen (developers on Windows); macOS/Linux supported; container backend optional |
| Compatibility | No requirement to modify DSH; can coexist with existing profile plugins; no un-cleanable locks or leases left after exit |
| Privacy | Memory/evidence exportable and deletable; no telemetry sent externally by default; credentials never stored in ledger or prompts |
| Security | High-risk actions denied by default; releases carry provenance; dependency license whitelist |
| Usability | Blocking must provide readable reason and next step; all failures traceable to events and evidence |

---

## 13. Distribution, Repository, and Licensing

### 13.1 Licensing

- **Project code and documentation**: MIT, copyright line `Copyright (c) 2026 Cairnline contributors` (to be replaced once final name is confirmed). SPDX identifier written into each package's `package.json`.
- **Upstream compatibility**: DSH itself is MIT (Copyright (c) 2026 DeepSeek). Cairnline depends on DSH packages as a downstream plugin and does not redistribute its source; if any DSH code snippets are reused, retain their copyright and license notices and note them in `NOTICE`.
- **Contributor agreement**: Adopt DCO (`Signed-off-by` on every commit), no CLA required; contributions are inbound=outbound under MIT.
- **Dependency policy**: Core packages allow MIT / Apache-2.0 / BSD-2/3 / ISC; weak copyleft only as optional external adapters and not in core distribution; introducing new dependencies requires justification of reason, license, and size. CI runs license scanning and SBOM generation.
- **Trademark**: Project name and logo do not grant trademark license; must not imply official DeepSeek endorsement. README explicitly states "unofficial community project".

### 13.2 Repository Structure (Planned)

```
cairnline/
├─ LICENSE                     MIT
├─ README.md                   English primary; README.zh.md synchronized
├─ CONTRIBUTING.md             Local development, commit conventions, DCO, review process
├─ CODE_OF_CONDUCT.md          Contributor Covenant
├─ SECURITY.md                 Private vulnerability reporting process and timelines
├─ GOVERNANCE.md               Maintainer model + lazy consensus + RFC process
├─ ROADMAP.md                  Points to docs/design and milestones
├─ CHANGELOG.md                Generated by Changesets
├─ docs/
│  ├─ DESIGN.md                This file (design source of truth)
│  ├─ adr/                     Architecture Decision Records (each replacement/deviation requires ADR)
│  ├─ user/                    Installation, configuration, concepts, operations manual
│  └─ compatibility.md         DSH version matrix
├─ packages/                   pnpm workspace, one DSH plugin/library per subdirectory
├─ evals/
│  ├─ tasks/                   Fixtures and acceptance criteria
│  ├─ fixtures/                Recorded streams, repository templates
│  └─ reports/                 CI-generated comparison reports (no large files committed)
├─ examples/profiles/          Directly usable cordis.patch.yml snippets
├─ scripts/                    Build, release, license checks (implementation phase)
└─ .github/
   ├─ workflows/               ci.yml, eval.yml, release.yml, codeql.yml
   ├─ ISSUE_TEMPLATE/          bug / feature / rfc
   └─ dependabot.yml
```

### 13.3 Release

- **Packages**: Publish to `@cairnline` scope per the package breakdown in 9.1 (registered at release time); additionally publish a `bundle` package name as the installation entry point.
- **Installation**: Install as a DSH profile bundle via the plugin manager; documentation provides standard steps for "no global installation modification" and rollback method (restore from backed-up profile configuration).
- **Versioning**: 0.x phase uses alpha / beta / stable three channels; prereleases use `-alpha.N` / `-beta.N`; breaking changes go through minor (0.x semantics) with migration notes.
- **Pipeline**: PR → type check/unit tests/license check/minimal smoke; main → build + publish to npm (GitHub Actions trusted publishing + provenance); tag → GitHub Release with CHANGELOG and SBOM.
- **Secure release**: Maintainers enable 2FA; publishing only executed by CI on protected tags; revocation and security advisory process documented in SECURITY.md.

### 13.4 Community

- Issue template requirements: DSH version, Profile, minimal reproduction, logs (redacted).
- RFC: Proposals that change public interfaces, policy defaults, or security boundaries go through RFC first; ADRs record finalized decisions.
- Governance: Maintainer model, lazy consensus for major decisions (7 days without objection); contributors promoted through sustained contribution.
- Documentation: README provides 30-second understanding, 5-minute run-through of a protected mission, and data sources for comparison with vanilla DSH.

### 13.5 Repository Creation Record

- M0 has completed name uniqueness check and created public repository **`https://github.com/SpringEcho/cairnline`** (MIT). Initial commit contains only governance and design documents (README, LICENSE, DESIGN, ADR, CONTRIBUTING, SECURITY, etc.), no implementation code.
- Each subsequent milestone delivered via branch / PR, merged into `main` after review and CI; prerelease tags synchronized with CHANGELOG; repository settings such as branch protection and Discussions completed at M1 kickoff.

---

## 14. Milestones and Exit Criteria

> **2026-12-20 Revision (ADR-0010)**: Items in the original M1 exit criteria that were not achieved (skill catalog progressive disclosure, exact tokenizer with ≤3% error acceptance, real vanilla DSH A/B baseline, cost ledger) have been formally converted to **M2 mandatory gates**; M1 is closed as **M1.1 usable (`0.1.1-alpha.0`)**, without claiming G1–G8 achieved. The M1/M2 rows in the table below are updated accordingly; the original M0 frozen goals themselves remain unchanged.

| Milestone | Name | Key Deliverables | Exit Criteria |
|---|---|---|---|
| **M0** | Design Freeze | This design passes review; name uniqueness check finalized (Cairnline); license/dependency/governance policies confirmed; public repository and ADR-0001..0008 established | Review comments cleared; scope frozen; this file marked Frozen v1.0; initial repository commit completed |
| **M1** `0.1.0-alpha` / `0.1.1-alpha.0` | Quick-win foundation (M1.1 usable) | Actually delivered: JSONL source of truth + SQLite projection, budget ledger/circuit breaker/aux rollup/manual recovery CLI, CJK-aware estimation + adapter, fail-open tool progressive disclosure, approval memory, SSRF guard, 11 deterministic regression fixtures, installable bundle; skill catalog library-level only | **Closed as M1.1 usable (partial scope)**: installable, 39 tests and 11 fixtures passing, CI green on both platforms, documentation honestly marks scope. Original "exact metering/skill wiring/real A/B/cost ledger targets" moved to M2 gates per ADR-0010, no longer M1 completion conditions |
| **M2** `0.2.0-alpha` | Mission Runtime + M1 Gate Closure | First complete ADR-0010 four gates (skill catalog progressive disclosure wiring; exact tokenizer + error acceptance; real vanilla DSH A/B baseline including ≥400k token long sessions + auto-review and large MCP scenarios; cost ledger + `mission:<id>:total` parent account); then Mission persistence, state machine, Plan, evaluator, recovery, structured compaction backend, basic dashboard | **All four ADR-0010 gates have reproducible evidence**; after force-killing Host, auto-recovery to continuable state and completion of example task; false-completion rate measured; completion must carry evidence |
| **M3** `0.3.0-beta` | Durable Orchestration | Durable workflows, task board leases and fencing, Handoff, worktree worker isolation, merge queue, conflict tasks, **container backend (mandatory, strong isolation delivered self-contained with installation directory)**, local small model embedding + external API, first batch of non-DSH worker adapters | Parallel repair fixtures pass: N workers in independent workspaces, conflicts resolvable, stale workers rejected; restart-resume succeeds; container backend available with package on clean machine without global Docker, explicitly blocks when unavailable |

| **M4** `1.0.0` | Memory and learning | Memory seam and local implementation + memcore bridge, evaluation regression gate, failure→proposal pipeline, model tiered routing and fallback, complete policy pages and documentation | All target metrics have baseline comparisons; documentation, contribution guide, compatibility matrix, and security advisory process ready; at least 3 external contributors merged |

At the end of each phase, publish a "baseline vs Cairnline" evaluation report (reproducible) as evidence of "more powerful."

---

## 15. Measurement Methodology

- **Baseline**: At M1 kickoff, select 10–20 task fixtures (covering S1–S5), run ≥ 3 times each on vanilla DSH and the target configuration, and take the median and distribution.
- **Comparison dimensions**: completion rate, false completion rate, recovery success rate, human intervention, cost, context tokens, latency, parallel throughput, security refusal behavior.
- **Fairness**: same model version, same budget cap, same temperature/reasoning effort settings, same machine class; tokenizer differences noted in the report.
- **No pre-filled numbers**: This document does not commit to specific improvement percentages; all target values are written to `evals/reports/BASELINE.md` after M0 baseline measurement and confirmed by review.

---

## 16. Risks and Mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| DSH is in rc, interface drift | Plugin breakage | Exact version verification, feature probing, adapter layer isolation, CI smoke tests, semver range widening only after verification |
| Scope creep (doing all five layers at once) | Can't finish / low quality | Milestone gates; M1 only pure-plugin quick wins; non-goals list |
| Durability overhead | Slower per step | Event batching and fsync amortization; force flush only at state transitions and settlement points; benchmark guard |
| Security overestimated | Users treat Cairnline as a sandbox | Threat model and limitations written into user docs; conservative default policy; recommend container backend for untrusted code |
| Windows sandbox/ACL differences | Inconsistent behavior | Windows as first-class CI target; worktree authorization issues noted in design; container backend as strong isolation path on Windows |
| Tokenizer availability | Measurement error | Pluggable adapters; calibration set; when unavailable, explicitly mark approx and relax budget thresholds |
| Plugin ecosystem conflicts | Existing profiles break | Coexistence tests with purge/memcore etc.; non-overlapping responsibilities; installable with rollback |
| Learning loop out of control | Auto policy changes cause risk | Proposal-based, human review, versioned, evaluation gate |
| Naming/trademark conflict | Rework | Duplicate check before M0 exit; backup names already listed |
| Maintainer burden | Project stalls | Governance docs, templates, automation, phased opening of contribution surface |

---

## 17. M0 Decision Record (Finalized)

The following decisions are frozen and recorded as ADRs respectively (see `docs/adr/`); they will not be reopened unless explicitly superseded by a new ADR.

| # | Question | Decision | ADR |
|---|---|---|---|
| 1 | Name / scope / ownership | Named **Cairnline** (cairn waymarker pile + line route). The original name Marathon's `dsh-marathon` is already taken, deprecated. GitHub: `SpringEcho/cairnline`; npm scope: `@cairnline/*` (no conflict found, register at publish time; if squatted, fall back to `cairnline-harness` / `dsh-cairnline` single package names, currently both free) | ADR-0001 |
| 2 | Local storage | **JSON event log + SQL**: each mission's JSONL event log is the single source of truth (append-only, readable, diffable, rebuildable); SQLite (WAL) is only a derived projection/index/lease/ledger query. Projections can be discarded and rebuilt at any time; after a crash, reconcile against the log | ADR-0002 |
| 3 | Vector retrieval | **Default built-in local small embedding model** (multilingual, quantized, offline, shipped with the installer, no network or key required) + SQLite FTS5 hybrid recall; **also supports external embedding API adapters** (OpenAI-compatible etc.), switchable by configuration; external keys go through the credential proxy | ADR-0003 |
| 4 | Container backend / strong isolation | **Mandatory in M3**, not a preview. Strong isolation is self-contained: container runtime bootstrap, image/rootfs templates, launcher and verification manifest are placed inside the Cairnline **install directory** and shipped with the package, not requiring users to pre-install Docker globally; when the platform is unsupported, explicitly `blocked`, never silently degrade to weak isolation. worktree / snapshot only as explicitly allowed degradation | ADR-0004 |
| 5 | Evaluator model and budget ownership | **Separate by default**: evaluator uses an independent provider/model (`evaluator.route`), can be manually switched to the same model as execution (`mode: unified`), switch recorded in mission metadata and evaluation report. **Budget**: within the mission total, set an execution sub-account (default 85%) and an evaluation sub-account (default 15%, configurable); evaluation costs are charged to the evaluation sub-account and rolled up to the mission total; evaluation sub-account exhausted → `blocked(evaluator-budget-exhausted)`, execution side must not borrow | ADR-0005 |
| 6 | Non-DSH agent backends | **First-class support**: `WorkerAdapter` abstraction, DSH in-process subagent as reference implementation; external backends (ACP, Codex CLI, Claude Code CLI, other agent harnesses) connected as black-box workers, degrading by capability declaration, continuity guaranteed by Handoff + workspace checkpoint, equally subject to lease/fencing, budget, effect ledger and evaluator constraints | ADR-0006 |
| 7 | Workflow engine selection | **Self-built minimal persistent state machine**, source of truth is its own event log, only borrows DSH workflow semantics, does not depend on experimental packages; if reuse is found better before M2, must explain via a new ADR | ADR-0007 |
| 8 | Capability manifest / permissions | M1 first lands with default policy + tool declarations (`sideEffect` level, required credentials/capabilities); M2 formalizes into capability manifest declared with the plugin and enforced by policy; delegation strictly attenuated | ADR-0008 |

**Post-M0 pending (does not block M1)**: specific selection and license review of the default embedding model (confirmed by M3 benchmark); specific container runtime implementation and per-platform availability matrix (completed before M3); formal trademark search (basic query before M1); priority of the first batch of external worker / embedding adapters (by community demand, from M3).

---

## 18. Appendix

### A. Configuration sketch (conceptual draft, not final fields)

```yaml
# docs illustration: shows the configuration surface, not a runnable config
cairnline:
  storage: { home: "$DSH_HOME/cairnline", event_log: jsonl, projection: sqlite }
  budgets:
    mission_default: { tokens: 2_000_000, cost_usd: 20, wall_minutes: 480, tool_calls: 2000, rounds: 60 }
    split: { execution: 0.85, evaluation: 0.15 }
    soft_ratio: 0.8
  context:
    compiler: { enabled: true, static_ratio: 0.4, dynamic_ratio: 0.4, memory_ratio: 0.1 }
    tools: { mode: progressive, core: [read, edit, pwsh, todo, present, ask_user] }
    skills: { catalog: compact, load: on_demand, max_body_tokens: 6000 }
    compaction: { backend: checkpoint-v2, keep_recent_turns: 6 }
  policy:
    rules: default            # bundled baseline
    remember_grants: true
    ssrf_guard: true
  workers:
    isolation: container      # default container from M3 (shipped in install dir); worktree | snapshot | in-place only explicit degradation
    max_concurrent: 8
    lease: { ttl_seconds: 120, heartbeat_seconds: 30 }
    adapters: [dsh-in-process, acp, codex-cli, claude-code-cli]
  evaluator:
    mode: separate            # separate (default) | unified (manually unified model)
    route: { provider: PLACEHOLDER_PROVIDER, model: PLACEHOLDER_MODEL }
    read_only: true
  memory:
    adapter: local            # local | memcore
    embedding: { provider: bundled-local, external: { api: PLACEHOLDER_EMBEDDING_API } }
    scopes: [mission, project, global]
  eval:
    suite: evals/tasks
```

### B. Decision record index

- ADR-0001 Adopt this design and project name: overlay without forking; named Cairnline (`docs/adr/0001-adopt-design-and-name.md`).
- ADR-0002 Local storage: JSONL event log as source of truth + SQLite derived projection.
- ADR-0003 Vector retrieval: built-in local small-model embedding + external API adapter.
- ADR-0004 Isolation: M3 container backend mandatory, strong isolation self-contained in install dir.
- ADR-0005 Evaluator: separate models by default, manually unifiable; execution/evaluation dual sub-account budget ownership.
- ADR-0006 Heterogeneous workers: first-class support for non-DSH agent backends (WorkerAdapter).
- ADR-0007 Orchestration engine: self-built minimal persistent state machine.
- ADR-0008 Capability manifest and delegation attenuation.

### C. References (baseline DSH 0.3.0-rc.2 in-install docs)

- `docs/architecture.zh.md`, `docs/agent-lifecycle.zh.md`, `docs/tool-execution-pipeline.zh.md`

- Package README "Known Limitations": dsh-compaction-basic, dsh-token-meter, dsh-goal-round-driver, dsh-tool-ralph, dsh-workflow, dsh-agent-team, dsh-jobs-local, dsh-schedule, dsh-sandbox, dsh-sandbox-local, dsh-sandbox-windows-acl, dsh-tool-web, dsh-web-fetch-http, dsh-user-approval, dsh-hook-protocol, dsh-tool-skill, dsh-session-query-sqlite, dsh-llm, dsh-llm-retry, dsh-workspace-changes, dsh-tool-present, dsh-experimental-worktree, dsh-tool-subagent, dsh-tool-subagent-control, dsh-ptc-runtime-node
- Upstream repository: `github.com/deepseek-ai/deepseek-harness` (MIT)

---

## 19. M1.1 Implementation Notes (2026-12-20, without modifying M0 frozen decisions)

> This section records calibrations of the implementation relative to the M0 design; decision details are in [ADR-0009](adr/0009-m11-budget-rollup-and-emergency-limits.en.md) and [ADR-0010](adr/0010-m1-closure-and-m2-gates.en.md), and incident evidence is in `docs/incidents/2026-12-20-cairnline-live-lockout-and-repair.md`.

1. **M1 has been closed as M1.1 usable (`0.1.1-alpha.0`, ADR-0010), not as G1–G8 acceptance passed.** Completed and locally tested within M1: JSONL source of truth + SQLite projection, budget ledger with LLM reservation/settlement/aux rollup, CJK-aware estimation + adapters, progressive tool disclosure (fail-open deny-list), policy rules and approval memory, SSRF guard, deterministic regression fixtures. The four unmet items from the original M1 exit criteria—progressive disclosure of the skill catalog (library function only), exact tokenizer and ≤3% error acceptance, real vanilla DSH A/B (including long sessions + auto-review), cost ledger—have been **formally converted to mandatory M2 gates** per ADR-0010; the independent evaluator/Mission Runtime still belongs to M2.
2. **Budget semantics (ADR-0009, with default execution mode revised by ADR-0011; ADR-0014 adds official price table and mission parent account; overrides the temporary M1.1 implementation of §9.2/ADR-0005)**: `budget.mode` defaults to **`advisory`**—each call still reserves/settles and records, limits/pressure are still displayed, but `llm/stream` is not blocked; hard limits are enabled only when `budget.mode: enforce` is explicitly set, at which point the default emergency limits `tokensIn 100M / tokensOut 2M`, the `<session>` total parent account + `<session>:aux` sub-account (default 20% sub-limit) rollup take effect, historical aux entries infer parent-child relationships via `:aux` without rewriting the ledger. Hard blocking occurs only at `llm/stream` reservation; the tool layer never rejects due to budget; limit adjustments can only be made by a human running `scripts/budget-admin.mjs` followed by reload. The built-in default is the DeepSeek official CNY peak/off-peak price table (`deepseek-flash`, `deepseek-v4-pro`; cache-hit/miss input and output priced separately; `budget.pricing.holidays` configurable; `costMicros` defaults to micro-CNY, unknown routes are 0); `wallMs` remains a display-only metric (counted from account creation), not a reservation hard bucket. `options.missionId` can attach `session:<id>` to `mission:<id>:total`; the Mission Runtime's wall-clock deadline is handled by the scheduler.
3. **Progressive tool disclosure**: due to the live hot-reload incident, the implementation was changed to a fail-open form of "deny-list of known non-core tools + union of host/agent catalogs + `tools/change` refresh"; this is a low-risk implementation of §9.5 "expose only the core set by default", but the completeness of the core tool list still depends on configuration and runtime catalog observation, and cannot be claimed to be immune to all DSH versions.
4. **Constraints that M2 must complete (ADR-0010 gates)**: skill catalog wiring, exact tokenizer and error acceptance, real vanilla DSH A/B baseline (including ≥400k token long sessions + auto-review and large MCP scenarios), cost ledger; explicit `mission:<id>:total` parent account uniformly covering execution/evaluation/aux; cost and wall-clock choose one (wire up or explicitly mark as not in effect); reset default thresholds using the real baseline. M2 must not be closed and G2/G5/G7 must not be claimed achieved until the four gates are satisfied.
5. **Distribution and repository state**: M1.1 fix changes only count as entering `main` after being committed, pushed, and CI has run; the CI green at `36c0b3c` before the incident fix does not cover uncommitted changes.
6. **M2 progress (ADR-0011..0014)**: budget default changed to advisory; G1 (skill catalog compression, seed set 1150→396 tokens, on-demand loading verified) and G2 (adaptive calibration, conversation 0.77% / auto-review 1.92% MAE) passed under the A-criteria confirmed by the owner, with automatic top-k and exact tokenizer deferred to future versions; G3 completed a real vanilla DSH vs Cairnline baseline with a separate official API key (2.25M character long session + auto-review max request 446,873/445,862 tokens; large MCP catalog resident tools 107→22), and the formal cost ¥1.139038 was computed per the official CNY price table; G3 still lacks recovery rate and dedicated security rejection cases. G4a (official price table, cost report) completed; G4b's `mission:<id>:total` parent account ledger API + plugin `missionId` seam completed and tested, awaiting actual integration by the future Mission Runtime.
7. **G3/G4 closure (ADR-0015)**: G3 added crash-consistency recovery fixtures (ledger/session/mission reservations rebuilt from JSONL after process death, orphan release, rollup recovery) 3/3 passed (100%), security rejection fixtures 4/4 passed (SSRF metadata/loopback/file/DNS-private, explicit deny rules, ask not silently allowed). G4 added audit event `account.reparented`, `MissionBudgetCoordinator` (persisting `missions.json` session→mission bindings), `cairnline_mission` tool (create/bind/limits/status); the plugin automatically resolves mission bindings at `llm/stream` and attaches existing/new sessions to `mission:<id>:total`; aux rolls up via session, execution/evaluation sub-accounts share the same envelope; bindings still resolve after restart (48/48 tests). **All four M2 gates G1–G4 passed within their declared scope**; the recovery rate scope is ledger/session/mission crash consistency, not a full task checkpoint engine; the full Mission Runtime (persistent task state machine, evaluator, task-level recovery orchestration) is the main body of the next step.
8. **Mission Runtime first slice (ADR-0016)**: `MissionRuntime` in `src/mission/runtime.js` implements an event-sourced (JSONL single-writer) Mission/Task/Attempt state machine: `expectedRevision` CAS; Plan/DAG validation and readiness; attempt `epoch` fencing, lease/heartbeat; output/checkpoint/handoff event persistence; `recordEvaluation` (pass requires evidence with hash; fail retries with a new attempt within maxAttempts, exhausting it fails the mission); after all done/pass, verifying→completed; cancellation propagation; `recoverOrphans` recovers from the log and reclaims expired leases; optional integration with `MissionBudgetCoordinator` (create opens mission total, claim binds execution session). Evidence: `tests/mission.test.js` 6/6, `evals/suites/m2-mission.mjs` 4/4 (reports `m2-mission.{json,md}`). Still a library-level first slice: real DSH worker/evaluator execution, Effect Ledger, handoff/context reconstruction, artifact/checkpoint hash verification, independent evaluation sub-account protection, automatic scheduling loop, merge queue/container/HITL are not yet implemented.
9. **Effect Ledger + MissionDriver (ADR-0017)**: `EffectLedger` (shared Mission JSONL) records `intent/committed/failed/unknown/compensated`; `runToolEffect` writes intent before execution, committed idempotency keys are not re-executed, unknown refuses retry; `recoverOrphans` reconciles orphan attempts (non-idempotent pending → unknown; idempotent/no-side-effect remains retryable; committed unchanged); `MissionRuntime.failAttempt` handles worker transient/permanent failures; `MissionDriver` + `FunctionWorkerAdapter`/`FunctionEvaluator` drive ready tasks claim→worker.run→submit→evaluate→recordEvaluation, with bounded retries for transient/evaluator exceptions, and permanent worker errors directly fail the mission. Evidence: `tests/effects-driver.test.js` 6/6, `evals/suites/m2-effects-driver.mjs` 4/4, `evals/reports/m2-effects-driver.{json,md}`; total tests 60/60. Still in-process adapters: real DSH/ACP/CLI worker/evaluator adapters, automatic tool-call writes to EffectLedger, independent evaluation sub-account budget protection, handoff/context reconstruction, artifact/checkpoint verification, background scheduling, merge queue/container/HITL are not yet implemented.

10. **ArtifactStore + Structured Handoff (ADR-0018)**: `ArtifactStore` (sha256 content addressing, atomic writes, deduplication, tamper detection); `MissionRuntime({artifacts})` validates checkpoint shape and artifactRefs before submit, and validates artifact existence/hash match for pass evidence before evaluation (failures `CHECKPOINT_CORRUPT`/`EVIDENCE_NOT_FOUND` do not change state); `buildHandoff`/`formatHandoff` generate a schemaVersion 1 brief from the previous attempt's output/checkpoint/handoff and evaluation history; `MissionRuntime.buildHandoffForTask` read-only query; `MissionDriver` fetches handoff before claim and passes it to the retry worker. Evidence: `tests/handoff-artifacts.test.js` 4/4, `evals/suites/m2-handoff-artifacts.mjs` 4/4, `evals/reports/m2-handoff-artifacts.{json,md}`; total tests 64/64. Still not implemented: real git verification of workspaceCommit, artifact quotas/retention/encryption/GC, real DSH/ACP/CLI worker/evaluator adapters, automatic tool→effect interception, separate evaluation sub-accounts, background scheduling, merge queue/containers/HITL.
11. **DSH Subagent Adapter (ADR-0019)**: `DshSubagentWorkerAdapter`/`DshSubagentEvaluator` based on injected `subagents.startActivation` and parent agent: worker prompt includes task+handoff, caller delivery, parses structured/text results, throws `SUBAGENT_FAILED` on non-completed, always disposes in finally; evaluator parses JSON verdict, on pass without evidence stores a real artifact via ArtifactStore or synthesizes sha256 evidence, throws `INVALID_EVALUATION` on invalid verdict. Evidence: `tests/dsh-subagent-adapter.test.js` 4/4, `evals/suites/m2-dsh-adapters.mjs` 4/4, `evals/reports/m2-dsh-adapters.{json,md}`; total tests 68/68. Verified DSH documented shape with fake activation service, not yet run integrated in a real DSH host; child session binding to mission budget, ACP/CLI/container adapters, automatic tool→effect, evaluation budget protection, git verification, quotas/GC, background scheduling, merge queue/HITL not implemented.
12. **Workspace Git Verification and Artifact GC (ADR-0020)**: `verifyGitCommit(workspaceDir,commit)` uses `git cat-file -e <commit>^{commit}` (argv array, rejects leading `-`/whitespace/overlong, 5s timeout, no network) to verify a real commit object; MissionRuntime optional `workspaceDir`/`workspaceVerifier`, invalid workspaceCommit before submit throws `CHECKPOINT_CORRUPT` and stays active. `ArtifactStore` adds `stats/delete/gc` (first expire by maxAgeMs, then trim oldest-first to maxBytes; dryRun does not delete; defaults configurable at construction). **No reference graph/pinning yet; callers must ensure in-use artifacts are not deleted**; does not verify commit matches workspace diff/files. Evidence: `tests/workspace-gc.test.js` 3/3, `evals/suites/m2-workspace-gc.mjs` 4/4, `evals/reports/m2-workspace-gc.{json,md}`; total tests 71/71.
13. **Automatic Tool→EffectLedger Interception (ADR-0021)**: `createToolEffectInterceptor({runtime})` can serve as a DSH `tools/execute` wrapper layer: looks up `findActiveAttemptBySession` by exec sessionId, on active attempt hit calls `beginIntent` then `next()`; on success commits + resultDigest, on `isError:true`/throw writes failed and returns/rethrows as-is; unknown/unresolved non-idempotent/already-terminal replay throw `EFFECT_UNKNOWN`/`EFFECT_UNRESOLVED`/`EFFECT_REPLAYED` respectively without executing; read-only tools default to none, others conservatively non-idempotent. MissionRuntime adds `attempt.session_bound`, `bindAttemptSession`, `findActiveAttemptBySession`; `DshSubagentWorkerAdapter` automatically binds `activation.childId` to the active attempt. Evidence: `tests/tool-effect-interceptor.test.js` 4/4, `evals/suites/m2-tool-effects.mjs` 4/4, `evals/reports/m2-tool-effects.{json,md}`; total tests 75/75. **Not yet wired into live plugin `tools/execute` (no host-wide MissionRuntime/attempt mapping), nor verified in a real DSH tool pipeline**; ACP/CLI/container adapters, evaluation budget sub-accounts, artifact reference pinning/auto-GC, background scheduling/merge queue/HITL still not implemented.
14. **Plugin-level MissionRuntime Wiring (ADR-0022)**: `apply` creates `MissionRuntime({file: dataDir/mission/events.jsonl, budgetCoordinator})` and registers `ctx.on('tools/execute', createToolEffectInterceptor({runtime: missionRuntime}))`; only sessions bound to an active attempt are intercepted, normal sessions/read-only tools pass through. Adds own core tool `cairnline_workflow` (create/plan/arm/start/claim/submit/evaluate/status/cancel/recover/list); `claim` by default binds the calling agent's sessionId to the attempt and mission budget envelope. Evidence: `tests/plugin.test.js` 15/15, `evals/suites/m2-workflow-plugin.mjs` 4/4, `evals/reports/m2-workflow-plugin.{json,md}`; total tests 76/76. Verified only with FakeCtx/FakeSubagents, not yet run end-to-end in a real DSH host + real provider; evaluator isolation/budget sub-accounts, workflow tool permission policy, background scheduling, parallel DAG, reference pinning/auto-GC, ACP/CLI/container adapters, merge queue/HITL not implemented.
15. **Execution/Evaluation Role Sub-accounts (ADR-0023)**: opt-in `budget.roleBudgets` (default enabled=false, executionShare 0.85/evaluationShare 0.15). When enabled and mission has explicit limits, coordinator uses `splitLimits` to create `mission:<id>:execution` / `:evaluation` sub-accounts and persists roleBudgets/roleAccounts; `bindSession` attaches parent account by role; mission total remains the combined upper bound. `MissionRuntime.createMission({limits})`, `recordEvaluation(..., evaluatorSessionId)`, `bindRoleSession`, `DshSubagentEvaluator` binding childId, `cairnline_workflow` create.limits/evaluate.evaluatorSessionId are wired. Evidence: `tests/mission-role-budgets.test.js` 3/3, `evals/suites/m2-role-budgets.mjs` 4/4, `evals/reports/m2-role-budgets.{json,md}`; total tests 79/79. Under default advisory, role limits are accounting-only and do not block (requires enforce); automatic blocked on evaluation budget exhaustion, evaluator permission isolation, workflow authorization policy, artifact pin/auto-GC, background scheduling/merge queue/HITL, real DSH host + real provider end-to-end not implemented.
16. **Automatic Mission Blocking on Budget Exhaustion (ADR-0024)**: `blockMissionForBudget` sets running/paused/verifying mission to blocked and saves reason/details (persisted, terminal/already-blocked not overwritten, cleared on resume). Plugin llm/stream reservation failure resolves mission/role, evaluation → `evaluator-budget-exhausted`, otherwise `budget-exhausted`, writes details then still throws original `CAIRNLINE_BUDGET_EXHAUSTED`; fixes llm/stream bug that mistakenly pulled sessions under role child back to mission total; workflow status shows blockedReason and adds resume; advisory does not block. Evidence: `tests/budget-blocks-mission.test.js` 4/4, `evals/suites/m2-budget-blocks.mjs` 4/4, `evals/reports/m2-budget-blocks.{json,md}`; total tests 83/83. Automatic unblock/retry scheduling, no blocking on unbound session/non-llm-stream rejection paths, evaluator permission isolation, workflow authorization policy, artifact pin/auto-GC, background scheduling/merge queue/HITL, real DSH host + real provider end-to-end not implemented.

17. **MissionSupervisor scheduling tick (ADR-0025)**: `MissionSupervisor({runtime,coordinator?,driver?,clock?,maxSteps?})`: `budgetRecovered` returns true only for a blocked budget reason with valid details, an existing account, and either an unlimited bucket or remaining>0; `tick` first runs recoverOrphans, then automatically CAS-resumes budget-blocked missions that can recover, and finally optionally drives running missions with worker/evaluator; it does not automatically raise limits, does not unblock non-budget blocks or terminal states, and isolates per-mission errors; `start/stop` optionally manage an unref timer that is not auto-started. Fixed MissionDriver.recordEvaluation not passing missionId, which caused task IDs with the same name across multiple missions to collide. Evidence: `tests/mission-supervisor.test.js` 4/4, `evals/suites/m2-supervisor.mjs` 4/4, `evals/reports/m2-supervisor.{json,md}`; total tests 87/87. The plugin does not auto-start timers / has no single-writer lock, no automatic limit raising/retry policy, evaluator isolation, workflow authorization policy, artifact pin/auto-GC, parallel DAG/merge queue/HITL, ACP/CLI/container adapter, or real DSH host + real provider end-to-end are not implemented.
18. **cairnline_workflow authorization policy (ADR-0026)**: opt-in `mission.authorization` (disabled by default). When enabled, `workflowTool.execute` calls `assertWorkflowAuthorized` at the top: a session bound to an execution may only list/status/claim/submit; one bound to an evaluation may only list/status/evaluate; an unbound session is treated as operator when operatorSessions is empty, otherwise only those in the list are operators and the rest are guests who may only list/status; `allowedRoles` can override per action; denial throws `CAIRNLINE_WORKFLOW_FORBIDDEN` without changing state. Evidence: `tests/workflow-authorization.test.js` 3/3, `evals/suites/m2-workflow-auth.mjs` 4/4, `evals/reports/m2-workflow-auth.{json,md}`; total tests 90/90. Configuration-level trust is not real user authentication; an operator claiming with its own session becomes an execution; tool visibility hiding, fine-grained ACL for other tools, evaluator read-only capability constraints, artifact pin/auto-GC, parallel DAG/merge queue/HITL, ACP/CLI/container adapter, and real DSH host + real provider end-to-end are not implemented.
19. **Evaluator read-only tool isolation (ADR-0027)**: `mission.authorization.evaluationDeniedTools` defaults to `['write','edit','apply_patch','pwsh','bash','cua_run_code','cairnline_mission']`; `deniedToolsForAgent` returns deny only for evaluation-bound sessions; `DshToolExposure.extraDenyForAgent` lets role deny override core/own tools; `MissionBudgetCoordinator.onChange` fires after bindSession, and the plugin hooks into `exposure.refreshAll()` to immediately recompute restrictions. Evidence: `tests/evaluator-isolation.test.js` 3/3, `evals/suites/m2-evaluator-isolation.mjs` 4/4, `evals/reports/m2-evaluator-isolation.{json,md}`; total tests 93/93. This is only a DSH visible-tool deny-list (not an OS/container read-only sandbox), and only for the evaluation role; artifact pin/auto-GC, parallel DAG/merge queue/HITL, ACP/CLI/container adapter, and real DSH host + real provider end-to-end are not implemented.
20. **ArtifactStore reference pinning and pin-aware GC (ADR-0028)**: `<dir>/pins.json` persists `pin/unpin/isPinned/pins` (owner/reason/expiresAt); active pins block normal `delete` (`force:true` force-deletes and clears the pin) and age/quota GC (`skippedPinned`); quota accounting includes pinned bytes and only evicts the oldest unpinned artifacts; expired pins are pruned; dry-run correctly accounts for remaining bytes including pinned. Evidence: `tests/artifact-pins.test.js` 4/4, `evals/suites/m2-artifact-pins.mjs` 4/4, `evals/reports/m2-artifact-pins.{json,md}`; total tests 97/97. Automatic pin/unpin based on active mission checkpoint/evidence is not yet implemented, nor is plugin-level scheduled GC; structured compaction, basic dashboard, and real DSH host + real provider hard-kill recovery end-to-end remain M2 closure gaps.
21. **Structured Compaction summary backend (ADR-0029)**: `buildStructuredCompaction` deterministic summary (structured handoff sections + machine-derived facts + evidence deduplication + verbatim tail keepTail); `cjkAwareCount` budgeting, omitting optional sections wholesale when over maxTokens while retaining mandatory facts/evidence/tail (honest overBudget reporting); `buildMissionCompaction(runtime,id,opts)` collects tasks/attempts/evaluations/evidence without modifying the mission. Evidence: `tests/structured-compactor.test.js` 4/4, `evals/suites/m2-structured-compaction.mjs` 4/4; total tests 101. Not yet registered as a DSH CompactionEngine seam, no LLM free-form summary/seq query integration.
22. **Basic dashboard (ADR-0030)**: `buildDashboardState` (missions/tasks/attempts/evaluations, accounts, roleBindings, counts), `renderDashboardHtml` (escaped, no external scripts, 5s refresh), `createDashboardServer` (localhost read-only GET/HEAD, /api/state, 404/405, close); `scripts/dashboard.mjs --data-dir`. Evidence: `tests/mission-dashboard.test.js` 3/3, `evals/suites/m2-dashboard.mjs` 4/4; total tests 104. Standalone local read-only server/CLI, not embedded in a DSH Web client slot, no authentication/write operations/event push; real DSH host hard-kill recovery end-to-end still to be done.
23. **Parallel DAG MissionDriver (ADR-0032, first slice of M3)**: `MissionDriver.runParallel(missionId,{worker,evaluator,concurrency=4,maxSteps=200})` bounded-concurrency pipeline; reuses runtime dependency gating and the claim/submit/evaluate/epoch/lease flow; per-task independent sessionId (function), optional workerIdFor; retryable errors switch epoch, single-pipeline error isolation, maxSteps cap; returns maxConcurrent/trace/error counts. Evidence: `tests/parallel-driver.test.js` 4/4, `evals/suites/m3-parallel-driver.mjs` 4/4; total tests 110. Not yet done: worker independent worktree/container isolation, merge queue/conflict tasks, cross-process locks, local small models/external APIs, non-DSH adapters, container backend self-contained delivery.
24. **worktree worker isolation + MergeQueue (ADR-0033, second slice of M3)**: `WorktreeManager` creates an independent git worktree/branch per attempt, commit/list/remove; `MergeQueue` serially merges in the integration worktree (--no-ff), cleanly aborts on conflict without a resolver while keeping the queue head, and completes the merge commit after the resolver edits; `drain` continues in FIFO order. Evidence: `tests/worktree-merge.test.js` 4/4, `evals/suites/m3-worktree-merge.mjs` 4/4; total tests 114. Not yet done: automatically wiring the parallel driver to the merge queue, conflict-resolution task/HITL auto-orchestration, queue persistence/cross-process locks, container backend, local small models/non-DSH adapters.
25. **MergeQueue persistence + parallel Driver auto-enqueue (ADR-0034, third slice of M3)**: `MergeQueue({queueFile})` atomically persists queue/integrated/history, restores pending/head conflict on restart; `runParallel({mergeQueue,resolveMergeConflict})` automatically enqueues pass worker output.branch/commit and drains, returning mergeResults/mergePending. Evidence: `tests/merge-persistence.test.js` 3/3, `evals/suites/m3-merge-persistence.mjs` 3/3; total tests 117. Not implemented: conflict task/HITL auto-orchestration, multi-process locks/idempotency, container backend, local small models, non-DSH adapters.

26. **CliWorkerAdapter non-DSH CLI worker (ADR-0035, M3 fourth slice)**: spawns an external CLI, passes input via stdin+CAIRNLINE_INPUT; parses JSON envelope/plain text; non-zero exit configurable as transient/permanent, timeout SIGKILL CLI_TIMEOUT, spawn error permanent; can be plugged directly into MissionDriver. Evidence: `tests/cli-adapter.test.js` 4/4, `evals/suites/m3-cli-adapter.mjs` 4/4; total tests 121. Not implemented: ACP/HTTP/container adapter, capability/credential passthrough, container backend, local small model/multi-process lock.
27. **Container backend capability probing + explicit blocked (ADR-0036, M3 fifth slice)**: `probeContainerRuntime` probes docker/podman `--version`, returns available runtime/version or blocked+CONTAINER_RUNTIME_UNAVAILABLE+checked+reason; `ContainerBackend.status/requireOrBlock` caches and throws structured errors, refuses silent in-place downgrade. Evidence: `tests/container-backend.test.js` 4/4, `evals/suites/m3-container-backend.mjs` 4/4; total tests 125. Not yet implemented: self-contained runtime/image shipped with package, actual container execution/isolation, container adapter/clean-machine acceptance/plugin scheduling blocking; conflicting tasks/HITL, multi-process lock, local small model still pending.
28. **Stale worktree/branch cleanup + MergeQueue idempotent enqueue (ADR-0037, M3 sixth slice)**: `pruneStale` retains items within activeIds/maxAgeMs and the main checkout/integration, cleans up expired worker worktrees and cairnline/wt-* branches; `enqueue` is idempotent for the same id. Evidence: `tests/stale-worktree-cleanup.test.js` 3/3, `evals/suites/m3-stale-cleanup.mjs` 3/3; total tests 128. Not implemented: multi-process lock, container runtime delivery/execution, local small model, conflicting tasks/HITL, periodic prune.
29. **MergeQueue cross-process single-writer lock + in-lock reload (ADR-0038, M3 seventh slice)**: `<queueFile>.lock` atomic mkdir/owner pid/stale mtime/timeout QUEUE_LOCKED; enqueue synchronous lock, processNext asynchronous lock; reload inside lock then operate/save, release in finally. Evidence: `tests/merge-lock.test.js` 4/4, `evals/suites/m3-merge-lock.mjs` 4/4; total tests 132. Not implemented: generic task board lock, lease heartbeat, container runtime delivery/execution, local small model, conflicting tasks/HITL.
30. **MissionSupervisor tick integrates periodic worktree cleanup (ADR-0039, M3 eighth slice)**: after tick recoverOrphans, protects by active attempt ids and pruneStale, returns prunedWorktrees; null when manager not configured. Evidence: `tests/supervisor-prune.test.js` 3/3, `evals/suites/m3-supervisor-prune.mjs` 3/3; total tests 135. Not implemented: plugin auto timer/multi-instance lock, self-contained container runtime/execution/adapter, local small model/API, conflicting tasks/HITL.
31. **Local/external model routing foundation (ADR-0040, M3 ninth slice)**: ModelRouter status caches availability; auto local→external, explicit route follows fallback(local/external/none); success returns route/model/baseUrl/fallbackUsed/tried, all unavailable throws MODEL_UNAVAILABLE(blocked/tried/status). Evidence: `tests/model-router.test.js` 3/3, `evals/suites/m3-model-router.mjs` 3/3; total tests 138. Not yet implemented: actual local model inference/external API requests/timeout retry cost/HTTP health check/credentials, self-contained container backend, conflicting tasks/HITL, plugin timer/multi-instance lock.
32. **HTTP model client (ADR-0041, M3 tenth slice)**: HttpModelAdapter calls OpenAI-compatible chat completions (optional Bearer apiKey not logged), parses content/usage/model, structured MODEL_HTTP_ERROR/MODEL_INVALID_RESPONSE/MODEL_TIMEOUT (AbortController), injectable fetchImpl. Evidence: `tests/model-client.test.js` 4/4, `evals/suites/m3-model-client.mjs` 4/4; total tests 142. Not implemented: local small model embedded with package/runtime/streaming tool calls/cost/health check/credential storage, self-contained container backend, conflicting tasks/HITL, plugin timer/lock.
33. **MergeQueue conflict escalation/HITL records (ADR-0042, M3 eleventh slice)**: unresolved conflicts create/reuse persistent escalations (id/itemId/ref/taskId/conflicts/status open/createdAt), exposed via status().escalations/escalationsList(); resolver success auto-resolves; resolveEscalation manually marks resolvedBy/note/resolvedAt. Evidence: `tests/merge-escalation.test.js` 3/3, `evals/suites/m3-merge-escalation.mjs` 3/3; total tests 145. Not implemented: automatic conflict tasks/HITL UI/notifications, self-contained container backend, local small model, plugin timer/multi-instance lock, task board lock.
34. **Conflict resolution task descriptor + escalation notification callback (ADR-0043, M3 twelfth slice)**: onEscalation notifies once for a newly created open escalation (no duplicate on reuse, exception isolated); conflictTaskFor returns a restricted descriptor (conflict-task:<id>/kind/goal/conflicts/ref/taskId/attemptId/maxAttempts2/allowedActions read,edit,test/escalationId), null when no open escalation or after resolution. Evidence: `tests/escalation-task.test.js` 2/2, `evals/suites/m3-escalation-task.mjs` 2/2; total tests 147. Not yet implemented: automatic submission to MissionRuntime/scheduling/HITL UI/approval; container backend/local small model/plugin timer/task board lock still missing.
35. **Conflict escalation materialized as draft Mission (ADR-0044, M3 thirteenth slice)**: dispatchConflictTask materializes an open escalation descriptor into an independent draft mission (createMission+acceptPlan single pending task), idempotent, returns null when no open escalation, does not auto arm/start. Evidence: `tests/conflict-task-dispatch.test.js` 2/2, `evals/suites/m3-conflict-task-dispatch.mjs` 2/2; total tests 149. Not implemented: auto start/scheduling, HITL UI/approval notifications, resolver write-back to mission, container backend/local small model/plugin timer/task board lock.

---

*This document is the M0 frozen version (Frozen v1.0) and contains no implementation code; the M1/M2 exit criteria in §14 and §19 are implementation notes subsequently calibrated via ADR-0010 and later ADRs. M0 completed: design freeze, naming decision (Cairnline), ADR-0001..0008, public repository and governance documents. M1 has been closed per ADR-0010 as M1.1 usable (`0.1.1-alpha.0`, partial scope); M2 has been closed per declared scope as `0.2.0-alpha.0` (ADR-0031, acceptance report docs/m2-acceptance.md): G1–G4 passed per declared scope, Mission Runtime ADR-0016–0031 implemented, real DSH headless host hard-kill recovery smoke PASS 9/9, falseCompletionRate=0.*
