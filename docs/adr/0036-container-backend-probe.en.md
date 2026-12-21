> [中文](0036-container-backend-probe.md) | English

# ADR-0036: Container Backend Capability Probing and Explicit blocked Semantics (M3 Slice 5)

- Status: Accepted; Date: 2026-12-20; Milestone: M3 `0.3.0-alpha.0` in progress

## Background

DESIGN §14 requires the M3 container backend to be delivered self-contained with the installation directory; when unavailable, it must be explicitly blocked, not silently degraded. This slice first lands the "capability probing + structured blocked" contract as the prerequisite interface for the subsequent self-contained container runtime; runtime packaging and container execution are not yet implemented.

## Implementation (`src/mission/container.js`, exported from `src/index.js`)

- `CONTAINER_BLOCKED_CODE = 'CONTAINER_RUNTIME_UNAVAILABLE'`.
- `probeContainerRuntime({runner=spawnSync, candidates=['docker','podman'], env?, timeoutMs?})`: executes `<cmd> --version` for candidate commands (validating safe characters); the first one with status=0 and non-empty stdout returns `{available:true,runtime,version,checked,code:null,blocked:false}`; otherwise `{available:false,runtime:null,version:null,checked,code:CONTAINER_BLOCKED_CODE,blocked:true,reason:'no container runtime executable found; refusing silent in-place fallback'}`. Runner throws/error codes are recorded in checked, not thrown.
- `ContainerBackend({candidates?, runner?, env?, image?, required?, timeoutMs?})`: `status()` probes on first call and caches (including image/required and blocked/code/reason); `requireOrBlock()` throws a structured error when unavailable (code=CONTAINER_RUNTIME_UNAVAILABLE, blocked=true, status), and returns the status when available. Never silently degrades to in-place.

## Evidence

- `tests/container-backend.test.js` 4/4: selects podman after docker fails and records order; all unavailable returns blocked code/reason/checked; requireOrBlock throws structured error including image/required; available status is cached (runner called only once) and a throwing runner becomes blocked (checked error=EACCES).
- `evals/suites/m3-container-backend.mjs` → `evals/reports/m3-container-backend.{json,md}` 4/4; full repository tests 125/125.

## Not Implemented (M3 exit criteria still missing)

- **Self-contained container runtime/image templates delivered with the installation directory** (currently only probes host docker/podman, not self-contained delivery);
- Actual worker execution inside containers, mounts/network/read-only root/resource limits, container adapter, clean-machine acceptance without global Docker;
- Scheduling blocked path not wired into MissionDriver/plugin (callers invoke requireOrBlock); conflicting tasks/HITL, multi-process locking, local small models/external APIs still to be done.
