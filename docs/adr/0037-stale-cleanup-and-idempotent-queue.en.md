> [中文](0037-stale-cleanup-and-idempotent-queue.md) | English

# ADR-0037: Stale worktree/branch cleanup + MergeQueue idempotent enqueue (M3 slice 6)

- Status: Accepted; Date: 2026-12-20; Milestone: M3 `0.3.0-alpha.0` in progress

## Implementation

- `WorktreeManager.pruneStale({activeIds=[], now=Date.now(), maxAgeMs=0, deleteBranches=true})`:
  - Only checks worker worktrees under `worktreeDir` (paths normalized with `path.resolve` to avoid Windows drive-letter slash differences); never touches the main checkout or `worktreeDir/integration`;
  - `attemptId = basename(path)`; those in `activeIds` are always kept (reason `active`); those with `now - mtime < maxAgeMs` are kept (reason `young`);
  - Removes stale worktrees (force + prune); if `deleteBranches` and the branch is `cairnline/wt-*`, deletes the local branch;
  - Returns `{removed:[{attemptId,path,branch}], kept:[{attemptId,reason}], checked}`.
- `MergeQueue.enqueue(item)` is idempotent: if the same `id` is already in the pending queue or the integrated list, returns the existing entry directly without appending again or merging again.
- Evidence: `tests/stale-worktree-cleanup.test.js` 3/3; `evals/suites/m3-stale-cleanup.mjs` 3/3 → `evals/reports/m3-stale-cleanup.{json,md}`; full repository tests 128/128.

## Not Implemented

- Multi-process queueFile single-writer lock / atomic merge for concurrent enqueue; cross-process task board lease lock;
- Self-contained container runtime shipped with the package / actual container execution / container adapter; local small-model embedding + external API; conflict task/HITL automatic orchestration; automatic periodic prune scheduling.
