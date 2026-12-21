> [中文](0055-dispatch-lock-dashboard-cli.md) | English

# ADR-0055: Conflict Task Dispatch Included in Queue Lock + Dashboard CLI Mounts MergeQueue (M3 P1 Consistency Follow-up Fix)

- Status: Accepted; Date: 2026-12-20; Milestone: M3 `0.3.0-alpha.0` in progress

## Implementation

1. **`MergeQueue.dispatchConflictTask` included in queueFile lock**
   - The public method first uses `_withSyncLock` to acquire the queue lock and reload the latest state, then calls `_dispatchConflictTaskUnlocked`; it shares the same file lock with enqueue/processNext/resolveEscalation to avoid concurrent overwrites of conflictMissions/queue.
   - If the lock is occupied and times out, it throws `QUEUE_LOCKED` and does not create a MissionRuntime mission; retrying after release succeeds.
   - Evidence: `tests/conflict-task-dispatch.test.js` 5/5 (new: when the lock is held, dispatch throws QUEUE_LOCKED and listMissions=0; after release, conflict-two is created).
2. **`scripts/dashboard.mjs` automatically mounts MergeQueue**
   - New parameters `--merge-queue-file` (default `<dataDir>/merge-queue.json`), `--repo-dir` (default dataDir), `--worktree-dir` (default `<dataDir>/worktrees`), `--target-branch` (default `cairnline/integration`).
   - At startup, constructs MergeQueue and passes it to `createDashboardServer`; the HTML HITL form embeds a random token; resolve POST goes through token/Origin/CSRF validation + queue lock.

## Still Unresolved

- The self-contained container backend/real execution is still an M3 hard blocker; the generic task board/ledger lock, local small-model embedding, and real conflict mission driving remain to be done.
