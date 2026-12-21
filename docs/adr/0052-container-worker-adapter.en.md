> [中文](0052-container-worker-adapter.md) | English

# ADR-0052: Container worker adapter + strict blocked execution path (M3 slice 20)

- Status: Accepted (adapter implementation; self-contained runtime delivery remains an M3 hard blocker); Date: 2026-12-20; Milestone: M3 `0.3.0-alpha.0`

## Implementation (`src/mission/container-worker.js`, exported from `src/index.js`)

- `ContainerWorkerAdapter({backend, image, runtime?, network='none', readOnlyRoot=true, memoryMb?, cpus?, pidsLimit?, tmpfs?, mounts?, extraArgs?, timeoutMs=60000, permanentOnNonZero=false, spawnImpl?})`; throws TypeError if backend/image is missing.
- `run(input)`:
  1. Must first call `backend.requireOrBlock()`; if no container runtime is available, immediately throws structured `CONTAINER_RUNTIME_UNAVAILABLE`, **does not spawn, does not silently degrade in-place**;
  2. `buildArgs` generates hardened run arguments: `run --rm -i --network none --read-only --memory <m> --cpus <n> --pids-limit <n> --security-opt no-new-privileges --tmpfs /tmp --volume <worktree>:/workspace --workdir /workspace ... <image>`; `input.worktreePath` is automatically mounted to `/workspace`;
  3. attempt input JSON is passed via stdin (`{missionId,task,attempt,handoff}`);
  4. stdout is parsed as a JSON envelope (output/handoff/checkpoint) or plain text/empty; non-zero exit yields `CONTAINER_EXIT_NONZERO` (transient by default, configurable as permanent), timeout SIGKILL yields `CONTAINER_TIMEOUT` (transient), spawn error is permanent; returns raw `{stdout,stderr,exitCode,runtime,args}`.
- Evidence: `tests/container-worker.test.js` 4/4 (args/stdin/JSON envelope; blocked does not spawn; non-zero/plain; timeout SIGKILL); full repository tests 161/161.

## Measured blocker on the current machine (must be recorded truthfully)

- In the current verification environment, `docker` / `podman` / `nerdctl` / `buildah` are all absent; `wsl` exists but no Linux distribution is installed; the DSH installation directory has no reusable container runtime.
- Therefore, in the current verification environment, calling `ContainerWorkerAdapter.run` with a real `ContainerBackend` will throw `CONTAINER_RUNTIME_UNAVAILABLE` at `requireOrBlock()` (this is the expected blocked behavior); there is no actual container execution evidence.
- To meet the M3 exit criterion "runtime/image templates delivered self-contained with the installation directory, usable on a clean machine without global Docker", legally redistributable portable container runtime/VM assets and image packaging still need to be provided; code alone cannot conjure container isolation on a Windows host without a runtime. The current adapter is the real execution path once those packaged assets are in place.

## Not implemented

- Self-contained runtime/image templates delivered with the package, acceptance on a clean machine without global Docker, end-to-end worker execution evidence inside a real container; built-in container runtime bootstrap/verification manifest; container-based acceptance of full parallel repair; local small model embedded with the package, real HITL driver, etc.
