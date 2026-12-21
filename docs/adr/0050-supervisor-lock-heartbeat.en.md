> [中文](0050-supervisor-lock-heartbeat.md) | English

# ADR-0050: Supervisor Lock Heartbeat Refresh (M3 Slice 19)

- Status: Accepted; Date: 2026-12-20; Milestone: M3 `0.3.0-alpha.0` in progress
- If `MissionSupervisor.tick` currently holds the lock (`_heldLock`), each tick updates the lock directory mtime (`fs.utimesSync`) as a heartbeat, so that long-running holders are not misjudged by `lockStaleMs` as crashed stale locks; errors are ignored when the lock has already been removed externally.
- Evidence: `tests/supervisor-lock.test.js` 4/4 (new: after setting the held lock's mtime to an old value, tick refreshes mtime > before; a competing supervisor is still rejected; stop releases); full repository tests 157/157.
- Not implemented: in-lock owner pid liveness check/lease renewal protocol; generic task board/ledger lock; self-contained container backend/execution/adapter, local small model bundled with the package, full parallel repair end-to-end acceptance.
