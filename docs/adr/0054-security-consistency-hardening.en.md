> [中文](0054-security-consistency-hardening.md) | English

# ADR-0054: M3 P0 Security and Consistency Stopgap Batch

- Status: Accepted; Date: 2026-12-20; Milestone: M3 `0.3.0-alpha.0`

This batch makes narrow-scope fixes for the P0 items in the risk retrospective, without adding new features:

## 1. CLI worker environment variable allowlist (`src/mission/cli-adapter.js`)

- By default, the full `process.env` is no longer inherited; only an allowlist is inherited (PATH/SystemRoot/WINDIR/COMSPEC/TEMP/TMP/TMPDIR/USERPROFILE/HOME/HOMEDRIVE/HOMEPATH/OS, case-insensitive).
- Even when `inheritEnv:true` is explicitly enabled, host variables containing KEY/TOKEN/SECRET/PASSWORD/PASSWD/CREDENTIAL/AUTH are filtered out; caller-specified `env` entries are preserved (caller-owned).
- `CAIRNLINE_INPUT` and `CAIRNLINE_WORKER_ID` remain unchanged.
- Evidence: `tests/cli-adapter-env.test.js` 1/1 (host DEEPSEEK_API_KEY/MY_CUSTOM_TOKEN do not appear in the child process; PATH is present; explicit APP_MODE/APP_TOKEN are passed through normally).

## 2. Dashboard write endpoint authentication + CSRF/Origin + in-lock resolve

- `createDashboardServer({token?})` generates a random token by default and exposes `token` on the returned handle; the HTML HITL form embeds a hidden token; `POST /api/escalations/:itemId/resolve` must carry the correct `token` (in body or `x-cairnline-token`), otherwise 403; a missing/invalid token does not change the escalation.
- By default, `Origin` is validated (host must match the request Host) and `Sec-Fetch-Site` is validated (only same-origin/none allowed); cross-site requests get 403; `allowUnauthenticatedWrites:true` is only an explicit escape hatch; `checkOrigin:false` can explicitly disable it (enabled by default).
- `MergeQueue.resolveEscalation` now goes through the queueFile synchronous lock + in-lock reload/save (`_resolveEscalationUnlocked` is reused internally by the already-locked processNext resolver path); if the lock is occupied and times out, it throws `QUEUE_LOCKED`, which the dashboard maps to 409.
- Evidence: `tests/dashboard-hitl.test.js` 2/2 (no token 403, evil Origin 403 and escalation remains open, with token 303 and resolved); `tests/merge-escalation.test.js` 4/4 (when the lock is held, resolveEscalation throws QUEUE_LOCKED and remains open; succeeds after release).

## 3. ContainerWorkerAdapter parameter hardening (`src/mission/container-worker.js`)

- By default, the image must be pinned by `@sha256:<64hex>` (otherwise `IMAGE_NOT_PINNED`); only `allowTaggedImage:true` explicitly allows tags.
- By default, a non-root user `65534:65534` is used (`user:'0'/'0:0'/'root...'` throws TypeError); `--cap-drop ALL` and `--user` are enforced in the hardened args.
- `extraArgs` only allows `--env`, `--label`, `--ulimit`, `--tmpfs` (flag+value pairs, rejecting NUL/newlines; tmpfs must be an absolute path); arbitrary override flags such as `--privileged` and `--network host` are rejected (`CONTAINER_ARG_REJECTED`).
- The mount target must be an absolute canonical path and must not contain `..`; `--network none`, `--read-only`, `--security-opt no-new-privileges`, and memory/CPU/pids limits are still retained.
- Evidence: `tests/container-worker.test.js` 4/4 (new digest/tag rejection, extraArgs rejection, root user rejection, cap-drop/user assertions).

## 4. Conflicting mission state no longer masquerades as complete (`MergeQueue`)

- The resolver or manual `resolveEscalation` only writes `conflictMissions[itemId].escalationResolved=true` and `resolvedAt`, and retains `completionAuthority:'mission-runtime'`; **it no longer changes `state` from draft/running to `resolved`**; MissionRuntime task state remains the sole completion authority.
- Evidence: `tests/conflict-task-dispatch.test.js` 4/4 (after resolver, state is still draft, escalationResolved=true, completionAuthority=mission-runtime, and this is preserved after reopening).

## 5. Hot reload does not automatically orphan (`src/index.js` / `src/config.js`)

- `mission.autoRecoverOnHotReload` defaults to false; within a process, booted directories are recorded by `dataDir` (globalThis set), and startup recoverOrphans only runs on the first apply; subsequent hot reloads in the same process are skipped by default, avoiding directly orphaning live active/expired attempts.
- Explicit `autoRecoverOnHotReload:true` can recover on hot reload; `autoRecoverOnStart:false` remains disabled.
- Evidence: `tests/startup-recovery.test.js` 3/3 (a second hot reload in the same process does not orphan; after explicit opt-in, it orphans).

## Evidence summary

- Targeted tests: `tests/cli-adapter-env.test.js`, `container-worker.test.js`, `dashboard-hitl.test.js`, `conflict-task-dispatch.test.js`, `merge-escalation.test.js`, `startup-recovery.test.js` total 18/18 passing; the full repository target of 166 tests is to be re-verified by CI.

## Remaining risks (not addressed in this batch)

- **Self-contained container backend** (required for M3) is still missing: the current verification environment has no docker/podman/WSL distro, and the container worker still only has fake-spawn unit tests; real container execution/clean-machine acceptance has not been completed.
- Cross-process locking and a formal lease protocol for the generic task board/ledger have not been implemented; the Supervisor lock is still an mtime heartbeat.
- Bundling a local small model with the package, real conflict mission driving/HITL notifications, and end-to-end container-based parallel repair have not been done.
- The Dashboard is still a standalone local service (not a DSH Web slot); there is no user account system (token/Origin are local protections, not a replacement for formal authentication).
- `ContainerWorkerAdapter` does not enforce a custom seccomp profile or read-only image signature verification; image digest only guarantees content addressing, not source trustworthiness.
