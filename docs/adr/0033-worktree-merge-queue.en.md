> [中文](0033-worktree-merge-queue.md) | English

# ADR-0033: Worktree Worker Isolation + MergeQueue Serial Integration (M3 Slice 2)

- Status: Accepted
- Date: 2026-12-20
- Milestone: M3 in progress (`0.3.0-alpha.0`)

## Background

The M3 exit criteria require N workers to execute in parallel in independent workspaces, with conflicts resolvable. ADR-0032 already provides bounded-concurrency DAG scheduling, but workers still share a workspace; this slice adds git worktree isolation and a serial merge queue.

## Implementation (`src/mission/worktree.js`, exported from `src/index.js`)

### WorktreeManager

- `new WorktreeManager({repoDir, worktreeDir?})`; `worktreeDir` defaults to `<repo>/.cairnline/worktrees` and may be placed outside the repository.
- `create({taskId, attemptId, baseRef='HEAD', branch?})`: creates an independent worktree + branch `cairnline/wt-<safe attemptId>` (or an explicit branch) for each attempt; validates branch/baseRef to prevent option injection; returns `{taskId,attemptId,branch,path,baseRef,baseCommit}`.
- `commitWorktree(path, message)`: `git add -A`; returns `{changed:false,commit:null}` if there are no changes; if there are changes, commits and returns `{changed:true,commit,branch}`. Commits use `-c user.name=Cairnline -c user.email=cairnline@local` and do not depend on a global git identity.
- `list()`: parses `git worktree list --porcelain`; `remove(path,{force:true})`: `git worktree remove --force` + `prune`.
- The main workspace is not modified; parallel workers can, inside `worker.run`, create a worktree by `attempt.id`, write files, commit, and write branch/commit into output/handoff/evidence.

### MergeQueue

- `new MergeQueue({repoDir, targetBranch='main', baseRef='HEAD', worktreeDir})`: creates/reuses an integration worktree at `<worktreeDir>/integration`. If `targetBranch` does not exist, it is created from `baseRef` (tests use `cairnline/integration`). Note: if targetBranch is already checked out in the main workspace, git does not allow the same branch to be attached to two worktrees; using an independent integration branch/directory is recommended.
- `enqueue({id?, ref, taskId?, attemptId?})`: ref is a branch or commit (rejects values starting with `-`); FIFO; `status()` returns queue/integrated/history.
- `processNext({resolve?})`:
  - Runs `git merge --no-ff --no-edit <ref>` in the integration worktree;
  - Success: records mergeCommit, dequeues, and adds to integrated/history;
  - Conflict: reads `git diff --name-only --diff-filter=U`; if there is no resolver, or it returns `false`/throws → `git merge --abort` to keep integration clean, **the item stays at the head of the queue**, returns `{status:'conflict', conflicts}`;
  - With a resolver: `await resolve({item, conflicts, worktreePath, repoDir, git})` can edit conflict files; on success the queue runs `git add -A` + `git commit -m "cairnline: resolve conflicts for <id>"` to complete the merge commit, records `resolvedConflicts`, dequeues, and continues.
  - Non-conflict failure: aborts and returns `{status:'error', error}`, item stays at the head of the queue.
- `drain({resolve?, max=100})`: merges continuously in FIFO order, stopping at an unresolved conflict/error; retrying `drain({resolve})` first retries the conflicting item at the head of the queue, then continues with subsequent items on success; returns `{results, integratedCount, pending}`.

## Evidence

- `tests/worktree-merge.test.js` (4/4):
  1. Two attempts have independent worktrees/branches; writes and commits do not affect each other, and files in the main workspace are unchanged; a no-change commit returns changed=false; list/remove work normally;
  2. MissionDriver.runParallel + WorktreeManager: two parallel workers each commit different files in independent worktrees/branches, `maxConcurrent=2`, 2 independent branches/commits, and no task files in the main workspace;
  3. MergeQueue cleanly integrates two branches into `cairnline/integration`: 2 integrated, pending 0, both files present, integration branch HEAD exists, and the main workspace is still on main;
  4. Conflict scenario: the first merge succeeds; the second conflicts and returns `conflicts:['line.txt']`, pending 1, and after abort integration has no MERGE_HEAD and remains `line=one`; retrying with a resolver completes the merge commit, the final file is `line=resolved`, integrated 2, pending 0, and the main workspace is still `line=base`.
- `evals/suites/m3-worktree-merge.mjs` → `evals/reports/m3-worktree-merge.{json,md}` (4/4).
- Full repository tests **114/114** (original 110 + 4 from this ADR); other eval suites remain passing.

## Explicitly Not Implemented / Subsequent M3 Slices

- The `runParallel` worker lifecycle/merge enqueueing has not yet been automatically wired into `MissionDriver` (currently workers create their own worktree/commit, and integration is driven by the caller/queue);
- Conflict resolution tasks (restricted-budget conflict task) and manual escalation/HITL are not yet automatically orchestrated; `resolve` is provided by the caller; MergeQueue is currently an in-process queue with no persistence/restart recovery/multi-Host locking;
- The container backend (required for M3, self-contained with the installation directory, no global Docker verification) has not yet been implemented; local small-model embedding/external API and non-DSH worker adapters have not been implemented;
- Rejection of stale workers is still guaranteed by MissionRuntime epoch/lease and submit/evaluate fence (ADR-0016/0021); a worktree-level stale-branch automatic cleanup policy has not yet been added; cross-process persistence/single-writer locking for the merge queue remains to be done.
