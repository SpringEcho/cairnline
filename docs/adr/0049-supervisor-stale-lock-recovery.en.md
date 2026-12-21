> [中文](0049-supervisor-stale-lock-recovery.md) | English

# ADR-0049: Supervisor Stale Lock Directory Reclamation (M3 Slice 18)

- Status: Accepted; Date: 2026-12-20; Milestone: M3 `0.3.0-alpha.0` in progress
- `MissionSupervisor` adds `lockStaleMs` (default 60000). When `start` creates the lock directory and encounters `EEXIST`, it checks mtime: `now - mtime > lockStaleMs` is treated as a crash leftover, deleted, and re-acquired via mkdir; otherwise it returns false to respect the holder. owner pid / finally stop semantics unchanged.
- Evidence: `tests/supervisor-lock.test.js` 3/3 (new: stale lock directory is reclaimed and owner acquired; fresh lock directory is respected with start=false); full repository tests 156/156.
- Not implemented: lease heartbeat / active renewal (mtime check only); generic task board/ledger lock; self-contained container backend/execution/adapter, local small model bundled with the package, full parallel repair end-to-end acceptance.
