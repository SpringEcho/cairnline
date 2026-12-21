> [中文](m3-gates.md) | English

# M3 Progress and Acceptance (0.3.0-beta, Conditionally Closed — Historical Slice Record)

- M2 was closed at `0.2.0-alpha.0` within its declared scope, see [m2-acceptance.md](m2-acceptance.en.md).
- **Current overall status (2026-12-21)**: M3 has been conditionally closed at `0.3.0-beta`; final acceptance see [m3-acceptance.md](m3-acceptance.en.md). The ADR-0032–0064 below are historical records of each slice; the "not yet completed/to be done" items reflect the state at that time and have been superseded by subsequent ADR-0065–0067 (default isolation integration/offline installer/clean-room/external provider) and M4 ADR-0068–0076. Independent physical machine installation verification and merging of 3 external contributors have not yet been completed.

## DESIGN §14 M3 Goals / Exit Criteria

- Goals: persistent workflow, task board leases and fencing, Handoff, worktree worker isolation, merge queue, conflict tasks, **container backend (mandatory, strong isolation delivered self-contained with the installation directory)**, local small model embedding + external API, first batch of non-DSH worker adapters.
- Exit criteria: parallel repair fixture passes (N workers with independent workspaces, conflicts resolvable, stale workers rejected); restart-and-resume succeeds; container backend is available with the package on a clean machine without global Docker, and explicitly blocks when unavailable.

## Completed Slices

### Slice 1: Parallel DAG MissionDriver (ADR-0032)

- `MissionDriver.runParallel(missionId,{worker,evaluator,concurrency=4,maxSteps=200})`: bounded concurrent pipeline, reusing runtime dependency gating (deps→ready), claim/submit/evaluate authoritative flow and epoch/lease fencing; supports per-task independent sessionId, retryable errors with epoch change, single pipeline error isolation, maxSteps limit; returns maxConcurrent/trace/error counts.
- Evidence: `tests/parallel-driver.test.js` 4/4; `evals/suites/m3-parallel-driver.mjs` 4/4 → `evals/reports/m3-parallel-driver.{json,md}`; full repository tests 110/110.
- Not implemented: worker independent workspace (worktree already provided by ADR-0033, container not done), merge queue already provided by ADR-0033 but not wired to automatic driver, cross-process scheduling lock, local small model, non-DSH adapter, container backend delivered with package.

### Slice 2: worktree Worker Isolation + MergeQueue Serial Integration (ADR-0033)

- `WorktreeManager({repoDir,worktreeDir?})`: `create({taskId,attemptId,baseRef?,branch?})` creates an independent git worktree/branch for each attempt; `commitWorktree` commits and returns commit/branch (changed=false if no changes); `list`/`remove`; does not depend on global git identity.
- `MergeQueue({repoDir,targetBranch?,baseRef?,worktreeDir})`: FIFO queue runs `git merge --no-ff --no-edit` in the integration worktree; on conflict without resolver, automatically aborts and retains the head item; resolver edits files then `git add -A` + merge commit; `drain({resolve})` serially continues subsequent items.
- Evidence: `tests/worktree-merge.test.js` 4/4; `evals/suites/m3-worktree-merge.mjs` 4/4 → `evals/reports/m3-worktree-merge.{json,md}`; full repository tests 114/114; parallel driver + independent worktree two-worker fixture passes, conflict-resolvable fixture passes.
- Not implemented: automatically wiring driver worker's worktree/commit into MergeQueue, conflict resolution task/HITL automatic orchestration, queue persistence/cross-process single-writer lock, container backend, local small model/external API, non-DSH adapter, stale-branch cleanup policy for stale artifacts.

## Pending at the Time (Historical Record; Subsequently Closed by ADR-0056–0067)

- worktree/container workspace isolation wired into parallel worker and merge queue/conflict resolution tasks;
- persistent task board cross-process lease/fencing, multi-Host scheduling and single-writer lock;
- container backend self-contained delivery and clean machine verification without global Docker (explicitly blocked when unavailable);
- local small model embedding + external API; first batch of ACP/CLI/container worker adapters;
- parallel repair fixture (N workers with independent workspaces, conflicts resolvable, stale workers rejected) + restart-and-resume end-to-end acceptance.

### Slice 3: MergeQueue Persistence + Parallel Driver Auto-Enqueue (ADR-0034)

- `MergeQueue` supports `queueFile`: atomically persists queue/integrated/history after enqueue/merge/conflict/error, restores pending and head conflict item on restart.
- `MissionDriver.runParallel` supports `mergeQueue`/`resolveMergeConflict`: passing worker outputs `output.branch`/`output.commit` are automatically enqueued and drained after all pipelines finish; returns `mergeResults`/`mergePending`; conflicts do not cause driver reject.
- Evidence: `tests/merge-persistence.test.js` 3/3; `evals/suites/m3-merge-persistence.mjs` 3/3 → `evals/reports/m3-merge-persistence.{json,md}`; full repository tests 117/117.
- Not implemented: conflict task automatic orchestration/HITL, multi-process queueFile single-writer lock/idempotent deduplication, container backend, local small model/external API, non-DSH adapter, cross-process task board lock.

### Slice 4: CliWorkerAdapter Non-DSH External CLI Worker (ADR-0035)

- `CliWorkerAdapter`: spawns external CLI, passes `{missionId,task,attempt,handoff}` via stdin + `CAIRNLINE_INPUT`; parses JSON envelope/plain text/empty output; non-zero exit `CLI_EXIT_NONZERO` (transient by default/permanentOnNonZero configurable), timeout SIGKILL `CLI_TIMEOUT`, spawn error permanent; can be used directly as worker for `MissionDriver.runParallel`/`runUntilIdle`.
- Evidence: `tests/cli-adapter.test.js` 4/4; `evals/suites/m3-cli-adapter.mjs` 4/4 → `evals/reports/m3-cli-adapter.{json,md}`; full repository tests 121/121.
- Not implemented: ACP/HTTP/container adapter, capability declaration/credential passthrough/approval, CLI argument delivery and streaming progress, container backend, local small model/external API, multi-process lock.

### Slice 5: Container Backend Capability Probe + Explicit blocked (ADR-0036)

- `probeContainerRuntime({runner,candidates})` runs `<cmd> --version` in sequence, returns runtime/version for the first available; if all unavailable returns `blocked:true, code:CONTAINER_RUNTIME_UNAVAILABLE, reason` and checked; runner throwing does not escape. `ContainerBackend.status()` caches result, `requireOrBlock()` throws structured error when unavailable (code/blocked/status:image,required), never silently degrades in-place.
- Evidence: `tests/container-backend.test.js` 4/4; `evals/suites/m3-container-backend.mjs` 4/4 → `evals/reports/m3-container-backend.{json,md}`; full repository tests 125/125.
- **Not implemented**: self-contained container runtime/image template delivered with installation directory, actual execution/isolation parameters inside container, container adapter, clean machine acceptance without global Docker, plugin scheduling block integration; conflict task/HITL, multi-process lock, local small model/external API.

### Slice 6: Stale worktree/branch Cleanup + MergeQueue Idempotent Enqueue (ADR-0037)

- `WorktreeManager.pruneStale({activeIds,now,maxAgeMs,deleteBranches})`: only handles worker worktrees under worktreeDir, retains activeIds and items within age, never touches main checkout/integration; removes stale worktrees and deletes `cairnline/wt-*` branches; path normalization fixes Windows slash differences.
- `MergeQueue.enqueue` deduplicates idempotently by id (returns directly if already present in pending or integrated).
- Evidence: `tests/stale-worktree-cleanup.test.js` 3/3; `evals/suites/m3-stale-cleanup.mjs` 3/3 → `evals/reports/m3-stale-cleanup.{json,md}`; full repository tests 128/128.
- Not implemented: multi-process queueFile lock/concurrent atomic merge, cross-process task board lock, self-contained container runtime/actual execution/adapter, local small model+external API, conflict task/HITL, periodic prune scheduling.

### Slice 7: MergeQueue Cross-Process Single-Writer Lock + Reload Under Lock (ADR-0038)

- When `queueFile` is set, uses `<queueFile>.lock` atomic mkdir lock (owner pid; mtime exceeding lockStaleMs is cleaned up; wait timeout QUEUE_LOCKED); `enqueue` uses synchronous lock, `processNext` uses async lock, released in finally; under lock `_reload()` latest queue/integrated/history before operating and `_save()`, avoiding stale instance overwrite.
- Evidence: `tests/merge-lock.test.js` 4/4; `evals/suites/m3-merge-lock.mjs` 4/4 → `evals/reports/m3-merge-lock.{json,md}`; full repository tests 132/132.

- Not implemented: cross-process locking for the generic task board/ledger, lease heartbeat replacing mtime, self-contained container runtime/actual execution/adapter, local small model + external API, conflict tasks/HITL, periodic prune.

### Slice 8: MissionSupervisor tick integrates periodic worktree cleanup (ADR-0039)

- `MissionSupervisor({runtime,worktreeManager?,worktreeMaxAgeMs=0,deleteWorktreeBranches=true})`: after recoverOrphans, tick calls `pruneStale` with the current active attempt ids and returns `prunedWorktrees` (removed/kept/removedIds/keptItems), or null when no manager is configured; does not touch the main checkout/integration.
- Evidence: `tests/supervisor-prune.test.js` 3/3; `evals/suites/m3-supervisor-prune.mjs` 3/3 → `evals/reports/m3-supervisor-prune.{json,md}`; full repository tests 135/135.
- Not implemented: plugin auto-scheduled supervisor timer/multi-instance lock; self-contained container runtime/actual execution/adapter, local small model + external API, conflict tasks/HITL, generic task board lock.

### Slice 9: Local/external model routing foundation (ADR-0040)

- `ModelRouter({local?,external?,fallback?,defaultRoute?,probe?})`: status caches configured/enabled/available/model/baseUrl; select auto prefers local→external, explicit route tries the primary then falls back per fallback(local/external/none), returning route/model/baseUrl/fallbackUsed/tried; throws MODEL_UNAVAILABLE(blocked=true/tried/status) when all are unavailable.
- Evidence: `tests/model-router.test.js` 3/3; `evals/suites/m3-model-router.mjs` 3/3 → `evals/reports/m3-model-router.{json,md}`; full repository tests 138/138.
- Not implemented: actual local small model embedding/inference, real external API requests/timeout retry/cost accounting, HTTP health checks/credentials; self-contained container runtime/execution/adapter, conflict tasks/HITL, plugin auto timer/multi-instance lock, task board lock.

### Slice 10: HTTP model client (local/external OpenAI-compatible routing, ADR-0041)

- `HttpModelAdapter({baseUrl,model,apiKey?,timeoutMs?,endpoint?,headers?,fetchImpl?})`: POST OpenAI-compatible chat completions (model/messages/max_tokens/temperature; Bearer apiKey is not logged), parses choices[0].message.content/usage/model; non-2xx → MODEL_HTTP_ERROR(status), non-JSON/missing content → MODEL_INVALID_RESPONSE, timeout/abort → MODEL_TIMEOUT transient; fetchImpl is injectable.
- Evidence: `tests/model-client.test.js` 4/4; `evals/suites/m3-model-client.mjs` 4/4 → `evals/reports/m3-model-client.{json,md}`; full repository tests 142/142.
- Not implemented: local small model bundled embedding/runtime/process management, streaming/tool calls/multimodal/retry backoff/cost accounting/HTTP health checks/credential storage; self-contained container backend/actual container execution/adapter, conflict tasks/HITL, plugin auto timer/multi-instance lock, task board lock.

### Slice 11: MergeQueue conflict escalation/HITL records (ADR-0042)

- Unresolved conflicts create/reuse an `escalations` record (id esc:<itemId>, itemId/ref/taskId/attemptId/conflicts/status open/createdAt), persisted in queueFile and exposed via status().escalations/escalationsList(); when the resolver completes a merge, it is automatically marked resolved (resolvedBy=resolver/resolvedAt); `resolveEscalation(itemId,{resolvedBy,note,at})` marks it manually, returning null if no match.
- Evidence: `tests/merge-escalation.test.js` 3/3; `evals/suites/m3-merge-escalation.mjs` 3/3 → `evals/reports/m3-merge-escalation.{json,md}`; full repository tests 145/145.
- Not implemented: automatic creation of conflict resolution tasks/HITL UI/approval notifications; self-contained container backend/actual execution/adapter, local small model bundled embedding, plugin auto timer/multi-instance lock, task board lock, full parallel repair end-to-end acceptance.

### Slice 12: Conflict resolution task descriptor + escalation notification callback (ADR-0043)

- MergeQueue `onEscalation` notifies once when a new open escalation is created (not repeated on reuse; callback exceptions are isolated); `conflictTaskFor(itemId)` returns `{id:conflict-task:<id>,kind:conflict-resolution,goal,conflicts,ref,taskId,attemptId,maxAttempts:2,allowedActions:[read,edit,test],escalationId}`, or null when there is no open escalation or after resolution.
- Evidence: `tests/escalation-task.test.js` 2/2; `evals/suites/m3-escalation-task.mjs` 2/2 → `evals/reports/m3-escalation-task.{json,md}`; full repository tests 147/147.
- Not implemented: descriptor is not yet automatically submitted to MissionRuntime/scheduling/HITL UI/approval; notification is local callback only; self-contained container backend/actual execution/adapter, local small model bundled embedding, plugin auto timer/multi-instance lock, task board cross-process lock, full parallel repair end-to-end acceptance.

### Slice 13: Materialize conflict escalation as draft Mission (ADR-0044)

- `MergeQueue.dispatchConflictTask({runtime,itemId,missionIdPrefix})`: materializes the conflict task descriptor of an open escalation into an independent draft mission (createMission createdBy=merge-queue + acceptPlan single task pending), idempotent (already exists → created:false), returns null when there is no open escalation; does not auto arm/start.
- Evidence: `tests/conflict-task-dispatch.test.js` 2/2; `evals/suites/m3-conflict-task-dispatch.mjs` 2/2 → `evals/reports/m3-conflict-task-dispatch.{json,md}`; full repository tests 149/149.
- Not implemented: auto-start/scheduling of the conflict mission, automatic HITL UI/approval notifications, resolver completion writing back mission completion; self-contained container backend/actual execution/adapter, local small model bundled embedding, plugin auto timer/multi-instance lock, task board cross-process lock, full parallel repair end-to-end acceptance.

### Slice 14: Explicit opt-in auto-start for conflict mission (ADR-0045)

- `dispatchConflictTask({...,autoStart=false})`: draft by default; autoStart:true arms the mission per the current revision + starts it after acceptPlan, returning started:true with the task ready; an existing mission is not started again (started:false).
- Evidence: `tests/conflict-task-dispatch.test.js` 3/3; full repository tests 150/150.
- Not implemented: automatically driving the mission, HITL UI/approval, resolver completion write-back; self-contained container backend, local small model bundled embedding, plugin auto timer/multi-instance lock, task board lock, full parallel repair end-to-end acceptance.

### Slice 15: Conflict escalation ↔ conflict mission association persistence and resolution write-back (ADR-0046)

- MergeQueue `conflictMissions` is persisted with queueFile; dispatchConflictTask records missionId/taskId/escalationId/state(draft|running)/dispatchedAt/resolvedAt; conflictMissionFor returns a copy; when the resolver completes or resolveEscalation is called manually, the associated mission is marked resolved + resolvedAt and saved.
- Evidence: `tests/conflict-task-dispatch.test.js` 4/4; full repository tests 151/151.
- Not implemented: only records/marks state, does not actually complete the MissionRuntime conflict mission task; no auto-driving/HITL UI/approval; self-contained container backend, local small model bundled embedding, plugin auto timer/multi-instance lock, task board lock, full parallel repair end-to-end acceptance.

### Slice 16: Plugin opt-in supervisor auto timer + lifecycle release (ADR-0047)

- `mission.supervisor={autoStart:false,intervalMs:30000}`; only when autoStart is true does the plugin create a MissionSupervisor and start(intervalMs), registering a ctx.effect stop hook; timer is unref'd, no worker/evaluator auto-configuration.
- Evidence: `tests/supervisor-autostart.test.js` 2/2; full repository tests 153/153.
- Not implemented: multi-instance single-writer lock; auto-driving with worker/evaluator; self-contained container backend/actual execution/adapter, local small model bundled embedding, task board cross-process lock, full parallel repair end-to-end acceptance.

### Slice 17: MissionSupervisor multi-instance single-writer lock (ADR-0048)

- Before Supervisor start, atomically mkdir(lockFile)+owner pid; EEXIST returns false without starting timer; stop clears timer and releases lock, non-holder stop does not affect others' locks; plugin autoStart defaults to `<dataDir>/mission/supervisor.lock` (configurable), only successful start registers ctx.effect for release.
- Evidence: `tests/supervisor-lock.test.js` 2/2, `tests/supervisor-autostart.test.js` 2/2; full repository tests 155/155.
- Not implemented: stale lock crash recovery/lease heartbeat; generic task board/ledger cross-process lock; self-contained container backend/actual execution/adapter, local small model bundled with package, full parallel repair end-to-end acceptance.

### Slice 18: Supervisor Stale Lock Directory Reclamation (ADR-0049)

- `MissionSupervisor` adds `lockStaleMs=60000`; start encountering EEXIST with lock directory mtime exceeding limit treats it as stale, deletes and reacquires; fresh lock returns false respecting holder.
- Evidence: `tests/supervisor-lock.test.js` 3/3; full repository tests 156/156.
- Not implemented: lease heartbeat/active renewal; generic task board/ledger lock; self-contained container backend/execution/adapter, local small model bundled with package, full parallel repair end-to-end acceptance.

### Slice 19: Supervisor Lock Heartbeat Refresh (ADR-0050)

- `tick()` refreshes lock directory mtime (utimesSync) as heartbeat when holding lock, preventing long-running holders from being misjudged as stale; competing instances still rejected; stop releases.
- Evidence: `tests/supervisor-lock.test.js` 4/4; full repository tests 157/157.
- Not implemented: in-lock owner pid liveness check/lease renewal protocol; generic task board/ledger lock; self-contained container backend/execution/adapter, local small model bundled with package, full parallel repair end-to-end acceptance.

### Parallel Repair End-to-End Acceptance (ADR-0051)

- Added `scripts/m3-parallel-repair-smoke.mjs`: real temporary git repo + MissionRuntime + runParallel(concurrency=2) + per-attempt worktree/branch + automatic MergeQueue + conflict resolver + stale worker rejection. 4 tasks (independent files a/b + shared.txt conflict c/d) execute in parallel and integrate into cairnline/integration; old worker commit after orphan is rejected with ATTEMPT_NOT_ACTIVE, epoch2 completes.
- Local result: **PASS 10/10 checks** (see `evals/reports/m3-parallel-repair.{json,md}`); verified the deterministic fixture for "N workers independent workspaces, conflicts resolvable, stale workers rejected" in M3 exit criteria.
- Still not meeting `0.3.0-beta`: self-contained container backend/clean machine acceptance without global Docker/actual container execution and adapter, local small model bundled with package, real-driven conflict mission/HITL UI, generic task board cross-process lock.

### Slice 20: Container Worker Adapter + Strict Blocked (ADR-0052)

- `ContainerWorkerAdapter`: must call backend.requireOrBlock before run (throws CONTAINER_RUNTIME_UNAVAILABLE without runtime, no spawn); buildArgs generates hardened arguments (--network none/--read-only/--memory/--cpus/--pids-limit/--security-opt no-new-privileges/--tmpfs/--volume worktree:/workspace/--workdir); stdin attempt JSON; parses envelope/plain text; non-zero exit CONTAINER_EXIT_NONZERO, timeout SIGKILL CONTAINER_TIMEOUT.
- Evidence: `tests/container-worker.test.js` 4/4 (fake spawn); full repository tests 161/161.
- **Environment probe record (at the time)**: this environment has no docker/podman/nerdctl/buildah, WSL has no distro installed; this limitation has been resolved by the subsequent QEMU microVM backend (ADR-0056).

### Slice 21: Dashboard HITL Conflict Escalation View + Manual Resolution Form/Endpoint (ADR-0053)

- buildDashboardState supports mergeQueue injection of escalations/conflictMissions; renderDashboardHtml adds HITL table: open escalation form POST /api/escalations/<itemId>/resolve (resolvedBy/note), resolved shows resolver/note; createDashboardServer supports this POST (JSON/urlencoded, 64KB limit, 303 redirect; unknown/unattached 404), other write methods still 405.
- Evidence: `tests/dashboard-hitl.test.js` 2/2 + `tests/mission-dashboard.test.js` 3/3; full repository tests 163/163.
- Scope: standalone local dashboard (not DSH Web slot), CLI does not auto-mount queueFile MergeQueue; no auth/CSRF; only records manual resolution, does not drive conflict mission completion/notification; self-contained container runtime/execution/adapter, local small model bundled with package, remaining 0.3.0-beta items still pending.

### P0 Security and Consistency Stopgap (ADR-0054)

- CLI worker default env allowlist, inheritEnv filters secrets; Dashboard resolve requires random token + Origin/Sec-Fetch-Site, resolveEscalation reloads/saves within lock; ContainerWorkerAdapter image digest (default), non-root user, --cap-drop ALL, extraArgs allowlist (--env/--label/--ulimit/--tmpfs); conflictMission resolution only marks escalationResolved without changing state (completion authority remains MissionRuntime); hot reload no longer auto-orphans (autoRecoverOnHotReload defaults to false; global boot registry per dataDir).
- Evidence: targeted 6 files 18/18; target full repository 166 (CI re-verification); ADR-0054.
- Still unresolved: self-contained container runtime/real execution acceptance, generic task board/ledger lock, local small model bundled with package, real conflict mission driving/HITL notification, etc.

### P1 Consistency Follow-up Fix (ADR-0055)

- `dispatchConflictTask` incorporated into queueFile lock (holding lock QUEUE_LOCKED does not create mission, succeeds after release); `scripts/dashboard.mjs` adds --merge-queue-file/--repo-dir/--worktree-dir/--target-branch and auto-mounts MergeQueue, HITL form carries random token.
- Evidence: `tests/conflict-task-dispatch.test.js` 5/5; document ADR-0055.
- Still unresolved: self-contained container runtime/real execution acceptance (M3 hard blocker), generic task board/ledger instance lock, local small model bundled with package, real conflict mission driving/HITL notification.

### Real Container Execution: QEMU microVM Container Backend (ADR-0056)

- `src/mission/qemu-container.js`: QEMU 11.2 TCG + Alpine 3.25 minirootfs temporary microVM (-nic none, no disk, 256MB, initramfs in-memory rootfs, independent guest per attempt); `QemuContainerBackend.run` injects /init, /worker.sh, /input.json, /workspace, serial marker parsing; `QemuContainerWorkerAdapter` integrated into MissionDriver; `scripts/provision-qemu-runtime.mjs` downloads and SHA-256 verifies QEMU/Alpine assets and silently installs to runtime directory.
- Measured: `scripts/m3-qemu-container-smoke.mjs --runtime-dir <runtime-dir>` actually boots QEMU microVM, Alpine 3.25.0 x86_64, nonLoopbackNics=0, MissionRuntime+MissionDriver task completed, attempt settled, evidence=1 → **PASS 6/6 checks**, report `evals/reports/m3-qemu-container.{json,md}`; unit test `tests/qemu-container.test.js` 3/3.
- Scope: QEMU microVM is not OCI/Docker image; runtime assets not committed to git, downloaded to runtime directory by provisioning (offline installer/bundled asset packaging still needs closure); guest worker is root (isolated within diskless networkless VM); in-container parallel repair end-to-end/local small model/HITL/generic lock still pending; 0.3.0-beta not released.

### QEMU Offline Runtime Bundle (ADR-0057)

- `verifyQemuBundle` + `scripts/build-qemu-offline-bundle.mjs`: builds standalone bundle directory from provisioned runtime (qemu/** + cache/kernel/minirootfs + manifest SHA-256), verifies required assets/path safety/hashes; verifies immediately after build.
- Measured: `build:qemu-bundle` built & verified; `smoke:qemu-offline` actually boots QEMU microVM from <runtime-dir>/qemu-offline-bundle → **PASS 6/6 checks**, report `evals/reports/m3-qemu-container-offline.{json,md}`; unit test `tests/qemu-container.test.js` 4/4.
- Still incomplete: release installer/MSI/offline zip distribution artifacts, clean machine installation acceptance with no cache and no network, in-container worktree parallel repair loop, local small model bundled with package, HITL real driving/notification, generic lock, M3 restart-resume acceptance and 0.3.0-beta.

### QEMU Runtime Offline Release zip (ADR-0058)

- `scripts/package-qemu-release.mjs`: build bundle → tar.exe zip (cairnline-qemu-runtime-0.3.0-alpha.0-win-x64.zip, 301,428,438 bytes, SHA-256 614d9103947981ef460cf17f45a5ae27d25d582ec3897c27564baea089db7c7b) → extract to a fresh temporary directory → verifyQemuBundle → real QEMU microVM smoke from the extracted directory.
- Measured: `verifiedExtracted=true`, post-extraction smoke **PASS 6/6** (Alpine 3.25.0 x86_64, nonLoopbackNics=0, mission completed, evidence=1); reports `evals/reports/m3-qemu-release.json`, `m3-qemu-release-smoke.{json,md}`.
- Still incomplete: clean runner installation acceptance on another fresh machine with no cache; container-based worktree parallel repair loop, local small model bundled embedding, HITL automatic driving/notification, generic task board/ledger lock, M3 restart-resume acceptance, 0.3.0-beta.

### QEMU worktree snapshot input + guest file return (ADR-0059)

- `collectWorktreeFiles`/`applyWorktreeFiles` + `QemuContainerWorkerAdapter({syncWorktree})`: worktree text snapshot injected into guest `/workspace` (skips .git/node_modules/binary/oversized), guest JSON envelope returns files, written back only when syncWorktree:true and rejects path escape; fixed workspace directory cpio injection.
- Measured: `smoke:qemu-worktree` real QEMU guest reads/writes worktree snapshot and writes back shared files/new files → **PASS 4/4**, reports `evals/reports/m3-qemu-worktree.{json,md}`; unit tests `tests/qemu-container.test.js` 6/6.
- Still incomplete: container-based parallel repair auto-commit/branch return + MergeQueue end-to-end, local small model bundled embedding/real inference, HITL automatic notification, generic task board/ledger lock, acceptance from release artifacts on another clean machine, M3 restart comprehensive acceptance, 0.3.0-beta.

### Container-based parallel repair end-to-end acceptance (ADR-0060)

- `QemuWorktreeWorkerAdapter`: independent worktree per attempt → QEMU microVM snapshot injection/guest editing/file return → host commit branch/commit → MissionDriver.runParallel automatic MergeQueue. `scripts/m3-qemu-parallel-repair-smoke.mjs`: 4 real QEMU microVM workers (a/b independent files, c/d shared.txt conflict), concurrency=2, automatic integration + resolver conflict resolution.
- Measured: **PASS 8/8 checks** (mission completed, maxConcurrent=2, 4 independent branch/commit, 4 integrated, conflict resolved, merged files present, primary untouched, QEMU runtime available); reports `evals/reports/m3-qemu-parallel-repair.{json,md}`.
- Still incomplete: local small model bundled embedding/real inference, conflict mission real driver completion write-back/HITL notification, generic task board/ledger lock, acceptance from release zip on another clean machine with no cache and no network, M3 restart-resume comprehensive acceptance, 0.3.0-beta.

### Local small model runtime + real inference (ADR-0061)

- `LlamaCliModelAdapter` (src/mission/local-model.js): invokes the llama.cpp b13547 Win CPU binary + TinyStories-260K GGUF delivered with the runtime directory, no network/no API key; status blocked explicitly `LOCAL_MODEL_UNAVAILABLE`; async chat constructs llama-cli arguments, parses generated content, structured errors for timeout/failure/empty output; injectable spawnImpl for unit tests.
- `scripts/provision-local-model.mjs` SHA-256 pinned download and extraction of llama.cpp binary and model to the runtime directory (runtime directory resolved by provisioning script, assets not committed to git); `scripts/m3-local-model-smoke.mjs` real inference `Once upon a time` 24 tokens, output non-empty and greedy twice consistent, **PASS 5/5 checks**, reports `evals/reports/m3-local-model.{json,md}`; unit tests `tests/local-model.test.js` 3/3.
- Note: TinyStories-260K is a real local GGUF small model, used for offline inference smoke, not an instruction-following assistant model; the external API path already has ModelRouter/HttpModelAdapter local HTTP tests, real external provider key not configured.

### Conflict mission real driver completion + HITL notification (ADR-0062)

- `MergeQueue.driveConflictMission({runtime,itemId,worker,evaluator})`: in-lock reload/auto arm+start draft mission → real `MissionDriver.runUntilIdle` → write back conflictMission according to MissionRuntime final state (state/completed/authority) → emit `conflict_mission.completed` notification; does not auto-resolve escalation (preserves resolver/human authority).
- `JsonlOutbox`/`HttpNotifier`/`CompositeNotifier` + MergeQueue notifier: escalation.open and conflict_mission.completed can be written to JSONL outbox or JSON POST webhook (Bearer/timeout/failure structure); notification failure does not break tasks/queue.
- Evidence: `tests/conflict-mission-drive.test.js` 2/2; document ADR-0062.
- Still incomplete: generic task board/ledger cross-process instance lock and formal lease protocol, installation acceptance from release zip on another fresh clean machine with no cache and no network, M3 restart-resume comprehensive acceptance, M3 acceptance report and 0.3.0-beta release.

### Generic dataDir instance lock + lease (ADR-0063)

- `acquireInstanceLock` (src/core/instance-lock.js): `<dataDir>/.locks/instance.lock` atomic directory lock + owner token/pid/heartbeat; cross-process conflict INSTANCE_LOCKED, stale expiration reclamation, same-pid hot-reload safe takeover, old handle does not mistakenly delete new lock, assertHeld detects INSTANCE_LOCK_LOST. Plugin apply enabled by default (mission.instanceLock.enabled, staleMs 120s), ctx.effect release, agent/pre-step refresh heartbeat.
- Evidence: `tests/instance-lock.test.js` 2/2; `tests/startup-recovery.test.js`, `supervisor-autostart.test.js` apply paths pass (7/7).

### M3 restart-resume comprehensive acceptance + closure (ADR-0064)

- `scripts/m3-restart-smoke.mjs`: real persisted MissionRuntime events + worktree/MergeQueue queueFile + instance lock; simulates process A crash leaving active attempt → process B replay + recoverOrphans + epoch retry + runParallel merge → process C reopen verifies persistent completion.
- Measured: **PASS 10/10 checks**, reports `evals/reports/m3-restart-resume.{json,md}`.
- Version bumped to `0.3.0-beta`, acceptance report `docs/m3-acceptance.md`. Installation testing on an independent physically clean machine has not yet been performed (same-machine release zip fresh extraction directory real QEMU smoke PASS 6/6).

### QEMU default isolation wiring + offline installation (ADR-0065)

- `mission.isolation` default mode=container/runtime=qemu/allowWorktreeFallback=false; `createQemuIsolation` resolves config→env→`<dataDir>/runtime/qemu-container`, manifest verification, missing QEMU_RUNTIME_UNAVAILABLE, hash mismatch QEMU_BUNDLE_INVALID, no silent fallback; `createWorker` returns QemuWorktreeWorkerAdapter; `ctx.cairnlineIsolation` exposed; `mission.localModel` + `createLocalModelRuntime` default `<dataDir>/runtime/local-model`.
- `scripts/install-qemu-runtime.mjs`: zip SHA-256 verification + extraction staging + verifyQemuBundle + atomic replacement + installed.json, fully offline without admin. Installed to `$DSH_HOME/cairnline/runtime/qemu-container` and `.../runtime/local-model`; live hot reload succeeded.
- Tests: `tests/qemu-isolation-wiring.test.js` 2/2; `tests/local-model.test.js` 4/4.

### Clean environment offline installation acceptance (ADR-0066)

- `scripts/m3-clean-room-install-smoke.mjs`: brand-new empty temporary home/cache/temp, release zip SHA-256 verification and installation into fresh `<home>/cairnline/runtime/qemu-container`; sanitized PATH=`C:\\Windows\\System32;C:\\Windows` (no docker/podman/qemu), no proxy/no QEMU env hook; verifies plugin default resolver mode=container/blocked=false/bundleOk=true and a real QEMU microVM smoke.
- Measured: **PASS 6/6 checks**, report `evals/reports/m3-clean-room-install.{json,md}`.
- Boundary: clean-room on the same physical machine; installation verification on an independent physically clean machine has not yet been performed.

### External API adapter acceptance (ADR-0067)

- `scripts/m3-external-api-smoke.mjs`: real TCP HTTP OpenAI-compatible loopback server (not a fetch mock), ModelRouter selects external → HttpModelAdapter Bearer request → content/usage parsing; **PASS 5/5 checks**, report `evals/reports/m3-external-api.{json,md}`.
- Boundary: the environment has no DEEPSEEK/OPENAI/ALIYUN key, real third-party providers were not called, and completion is not claimed.
