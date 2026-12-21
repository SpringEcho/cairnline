> [中文](0038-merge-queue-file-lock.md) | English

# ADR-0038: MergeQueue Cross-Process Single-Writer Lock + In-Lock Reload (M3 Slice 7)

- Status: Accepted; Date: 2026-12-20; Milestone: M3 `0.3.0-alpha.0` in progress

## Implementation (`MergeQueue`, `src/mission/worktree.js`)

- Constructor options add `lockTimeoutMs` (default 3000) and `lockStaleMs` (default 60000); when `queueFile` is set, the lock path is `<queueFile>.lock`.
- The lock uses an atomic `mkdir` directory (containing an owner pid file); if it already exists and its mtime exceeds `lockStaleMs`, it is treated as a crash leftover and cleaned up before retrying; otherwise it waits until timeout and throws `QUEUE_LOCKED`.
- All write paths hold the lock:
  - `enqueue`: synchronous lock (Atomics.wait short polling); in-lock `_reload()` loads the latest queue/integrated/history from disk → idempotent deduplication → append → `_save()` → release lock; prevents multiple instances from overwriting each other with stale in-memory state.
  - `processNext`: asynchronous lock (setTimeout polling to wait for release); in-lock `_reload()` → perform merge/conflict handling → `_save()` → release lock; `drain` still follows FIFO and stops on conflict.
- The lock is released in finally, so it is released on exception/conflict/success; when there is no queueFile, in-process behavior is preserved.

## Evidence

- `tests/merge-lock.test.js` 4/4: stale lock is cleaned up and released after successful enqueue; a fresh lock causes enqueue to throw `QUEUE_LOCKED`, and enqueue succeeds after release; two stale instances each enqueue and the file retains both entries (in-lock reload does not lose data); processNext waits 50ms for the lock holder to release and then completes the merge.
- `evals/suites/m3-merge-lock.mjs` → `evals/reports/m3-merge-lock.{json,md}` 4/4; full repository tests 132/132.

## Not Implemented

- The lock only covers MergeQueue (the task board/ledger/other files have no general cross-process lock); lock owner crashes rely on mtime expiry rather than lease heartbeats; there is no crash-consistency proof beyond filesystem atomic rename;
- Self-contained container runtime/image delivery and actual container execution/adapter, local small-model embedding + external API, conflict task/HITL automatic orchestration, and periodic prune scheduling remain to be done.
