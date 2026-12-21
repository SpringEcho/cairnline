> [中文](0047-plugin-supervisor-autostart.md) | English

# ADR-0047: Plugin opt-in supervisor auto timer + lifecycle release (M3 Slice 16)

- Status: Accepted; Date: 2026-12-20; Milestone: M3 `0.3.0-alpha.0` in progress

## Implementation

- `config.mission.supervisor = {autoStart:false, intervalMs:30000}` (disabled by default, preserving existing behavior).
- Plugin `apply` after MissionRuntime/startup recovery: only when `mission.supervisor.autoStart===true`, create `MissionSupervisor({runtime})`, call `start()` with `intervalMs` (default 30000ms); and register a release hook via `ctx.effect(() => () => supervisor.stop())` to clean up the timer on plugin dispose/reload.
- The timer remains unref'd; a supervisor tick only does recoverOrphans, budget recovery resume, optional worktree prune (if configured), and does not drive when there is no worker; it will not automatically configure a worker/evaluator.
- Evidence: `tests/supervisor-autostart.test.js` 2/2 (default and explicit false add no new timer effect; true adds one releasable timer effect and disposes cleanly); full repository tests 153/153.

## Not Implemented

- Multi-instance single-writer lock (two Hosts autoStarting simultaneously may still tick in parallel); the timer does not automatically drive tasks with a worker/evaluator; self-contained container backend/actual execution/adapter, bundling a local small model, cross-process task board lock, and full parallel repair end-to-end acceptance remain to be done.
