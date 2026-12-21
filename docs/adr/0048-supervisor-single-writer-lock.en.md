> [中文](0048-supervisor-single-writer-lock.md) | English

# ADR-0048: MissionSupervisor Multi-Instance Single-Writer Lock (M3 Slice 17)

- Status: Accepted; Date: 2026-12-20; Milestone: M3 `0.3.0-alpha.0` in progress

## Implementation

- `MissionSupervisor({..., lockFile?})`; `start({..., lockFile?})` before starting the timer:
  - If lockFile is configured: create the parent directory and atomically `mkdir(lockFile)`, write the owner pid file; only after success continue setting up the timer;
  - If already occupied (EEXIST), return false without creating/starting the timer; non-EEXIST errors are thrown;
  - If timer creation fails, release the already-acquired lock.
- `stop()` clears the timer and releases the lock; a non-holder calling stop returns false and will not delete someone else's lock.
- Plugin `mission.supervisor.autoStart:true` defaults to lockFile=`<dataDir>/mission/supervisor.lock` (overridable via `mission.supervisor.lockFile`); only registers the `ctx.effect` release hook when start succeeds; silently skips when the lock is held by another instance, without starting a duplicate timer.
- The lock is an atomic mkdir directory (not a lease heartbeat); stale lock directories are not automatically cleaned up (after a process crash, manual/future stale handling is required).
- Evidence: `tests/supervisor-lock.test.js` 2/2 (first start acquires lock/owner pid; second start=false and stop does not affect the holder; after stop, the lock is released and can be acquired by the next one; without lockFile, old behavior is preserved); `tests/supervisor-autostart.test.js` 2/2; full repository tests 155/155.

## Not Implemented

- Stale lock crash recovery/lease heartbeat; general task board/ledger cross-process lock; self-contained container backend/actual container execution/adapter; local small model bundled with the package; full parallel repair end-to-end acceptance.
