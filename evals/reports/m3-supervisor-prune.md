# Cairnline eval report — m3-supervisor-prune

- version: 0.1.0
- fixtures: 3 (passed 3, failed 0)
- duration: 5312 ms

| Fixture | Baseline | Cairnline | Result |
|---|---|---|---|
| supervisor-prune-active-protected — Supervisor tick prunes stale worker worktrees/branches while protecting active attempt worktree | stale worktrees only cleaned manually; active worker collateral risk | removed=stale-1; keptActive=att_d0d868a2296048c0bc80:active; branchDeleted=true | PASS |
| supervisor-prune-age-integration — Tick honors worktreeMaxAgeMs and never prunes integration worktree | periodic cleanup deletes young work or integration worktree | removed=old-1; kept=young-1:young; integrationKept=true | PASS |
| supervisor-prune-disabled-default — Supervisor without worktreeManager reports prunedWorktrees null | tick unexpectedly touches filesystem without manager | prunedWorktrees=null | PASS |
