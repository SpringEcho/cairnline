> [中文](0063-general-instance-lock.md) | English

# ADR-0063: dataDir Generic Single-Writer Instance Lock + Lease/Fencing (M3 Consistency Closure)

- Status: Accepted; Date: 2026-12-20; Milestone: M3 `0.3.0-beta`

## Implementation

- `src/core/instance-lock.js`: `acquireInstanceLock({dataDir,lockDir?,name?,pid?,now?,staleMs?,samePidTakeover?})`
  - Directory lock `<dataDir>/.locks/instance.lock`, containing `owner.json` (token/pid/hostname/acquiredAt/heartbeatAt/purpose);
  - Atomic `mkdir` acquisition; when it already exists, read owner/mtime: only reclaimable after exceeding staleMs (crash recovery); same-process hot reload explicitly takes over safely with `samePidTakeover:true`;
  - Returns handle: `token`/`fencingToken`, `heartbeat()` (refreshes owner + directory mtime), `assertHeld()` (throws `INSTANCE_LOCK_LOST` if lost), `owns()`, `release()` (deletes only if the token is still the owner, so an old handle will not mistakenly delete a new lock);
  - Cross-process conflict throws `INSTANCE_LOCKED`, with owner information attached.
- Integrated into `src/index.js` apply: defaults to `mission.instanceLock.enabled=true` (staleMs 120000), acquires the dataDir lock before any ledger/runtime is opened; `ctx.effect` cleanup releases it; the `agent/pre-step` hook refreshes the heartbeat; can be disabled via configuration with `mission.instanceLock.enabled:false`.
- Purpose: protects single-writer access to all persistent state under the same dataDir, including MissionRuntime `mission/events.jsonl`, BudgetLedger `ledger/events.jsonl`, `missions.json`, token calibration, etc.; MergeQueue's own queueFile lock and Supervisor's own lock remain independent.
- Evidence: `tests/instance-lock.test.js` 2/2 (mutual exclusion INSTANCE_LOCKED, stale reclamation, same-pid takeover without an old handle mistakenly deleting, heartbeat, lock loss INSTANCE_LOCK_LOST); existing `startup-recovery.test.js`/`supervisor-autostart.test.js` apply paths continue to pass (7/7 total).

## Scope

- All MissionRuntime/ledger write paths must go through plugin apply or explicitly hold `acquireInstanceLock`; scripts/tests that directly bypass the plugin to construct a bare `MissionRuntime` will not automatically obtain the lock.
- The lock is at the dataDir level; remote shared filesystems/network drives require underlying atomic mkdir/rename support. The fencing token is for upper layers to verify lock ownership, not a database transaction ID; it is not enforced on every JSONL append.
