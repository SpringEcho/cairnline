# Cairnline eval report — m3-stale-cleanup

- version: 0.1.0
- fixtures: 3 (passed 3, failed 0)
- duration: 6753 ms

| Fixture | Baseline | Cairnline | Result |
|---|---|---|---|
| stale-cleanup-active-kept — pruneStale removes inactive worktrees/branches while keeping activeIds | stale attempt worktrees and branches accumulate forever | removed=stale-a; keptActive=active-b:active; branchDeleted=true | PASS |
| stale-cleanup-age-and-integration — pruneStale honors maxAgeMs and never removes the MergeQueue integration worktree | age policy or integration worktree not protected | removed=old-1; kept=young-1:young; integrationKept=true | PASS |
| merge-enqueue-idempotent — MergeQueue.enqueue deduplicates pending and already-integrated ids | duplicate enqueue re-adds or re-merges the same integration item | pendingAfterDup=1; integrated=1; pendingAfterMergedDup=0; integratedFinal=1 | PASS |
