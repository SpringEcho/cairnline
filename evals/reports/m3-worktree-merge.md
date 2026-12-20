# Cairnline eval report — m3-worktree-merge

- version: 0.1.0
- fixtures: 4 (passed 4, failed 0)
- duration: 18913 ms

| Fixture | Baseline | Cairnline | Result |
|---|---|---|---|
| worktree-isolation-basic — WorktreeManager creates independent worktree/branch per attempt, commits together, and removes cleanly | workers edit shared checkout and collide | branches=cairnline/wt-att-a,cairnline/wt-att-b; primaryClean=true; commitNoop=false | PASS |
| parallel-workers-independent-worktrees — Parallel driver workers each commit in their own worktree/branch, leaving the primary worktree untouched | parallel workers share one working directory | status=completed; maxConcurrent=2; independentBranches=2; primaryUntouched=true | PASS |
| merge-queue-clean-integration — MergeQueue integrates multiple branch commits serially into an integration branch | no serial integration queue for worker branches | integrated=2; pending=0; targetHead=8233025a; bothFiles=one,two | PASS |
| merge-queue-conflict-resolved — MergeQueue aborts unresolved conflict cleanly, keeps item queued, and a resolver completes the merge commit in order | conflicts corrupt target or cannot be resolved/replayed in order | first=conflict/line.txt; pending=1; retried=merged; resolvedFile=line=resolved; integrated=2 | PASS |
