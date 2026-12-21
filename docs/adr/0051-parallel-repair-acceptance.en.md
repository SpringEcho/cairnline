> [中文](0051-parallel-repair-acceptance.md) | English

# ADR-0051: M3 Parallel Repair End-to-End Acceptance Fixture (worktree + MergeQueue + Conflict Resolution + Stale Worker Rejection)

- Status: Accepted; Date: 2026-12-20; Milestone: M3 `0.3.0-alpha.0` (acceptance item progress; `0.3.0-beta` still requires a self-contained container backend)

## Acceptance Instrument: `scripts/m3-parallel-repair-smoke.mjs`

- Temporary real git repository (main initial commit, shared.txt/base.txt) + temporary worktree/integration root directory; does not touch the user's repository.
- **Parallel repair mission** (MissionRuntime + MissionDriver.runParallel concurrency=2):
  - 4 tasks: a writes a.txt, b writes b.txt, c/d both modify shared.txt (creating a real conflict);
  - each worker writes files and commits in its own attempt worktree/branch, outputting `{branch,commit}`;
  - evaluator returns pass with an evidence hash;
  - after all pipelines finish, runParallel automatically enqueues the 4 branches into MergeQueue and drains it; the c/d conflict is resolved by `resolveMergeConflict` editing `shared.txt` to `value=resolved-c+d`, and the queue automatically completes the merge commit;
  - asserts mission completed, 4 tasks done, maxConcurrent=2, 4 independent worktrees/branches/commits, all 4 branches merged, pending=0, conflict detected and resolver called only once, all escalations resolved, integration contains a/b/resolved shared, and the primary worktree remains at base with no a/b.
- **Stale worker rejection** (independent stale-demo mission):
  - old-worker claims stale-task (ttlMs=100), clock advances 250ms → recoverOrphans reclaims 1 attempt (orphaned);
  - old worker submits with old epoch/attempt → throws `ATTEMPT_NOT_ACTIVE` and is rejected;
  - new-worker claims with epoch 2 → submits → evaluates pass → mission completed; attempt status orphaned→settled.
- Outputs `evals/reports/m3-parallel-repair.{json,md}`; this local run **PASS 10/10 checks**: parallelMissionCompleted, fourTasksDone, boundedParallelismObserved, fourIndependentWorktreesAndBranches, fourBranchesIntegrated, conflictWasDetectedAndResolved, mergedFilesPresent, primaryWorktreeUntouched, staleWorkerRejected, newEpochCompletedAfterFencing.

## Scope

- Real git worktree/merge commit + real MissionRuntime/MissionDriver/MergeQueue code paths; worker/evaluator are in-process deterministic functions (no LLM/network).
- This is deterministic acceptance evidence for the "parallel repair fixture (N workers with independent workspaces, resolvable conflicts, stale workers rejected)" item in the M3 exit criteria; it **does not replace** self-contained container backend / clean-machine acceptance without global Docker, nor is it real container execution or a real-model end-to-end test.
- M3 still lacks: self-contained container backend, actual container worker adapter, bundled local small-model embedding/inference, real-driven conflict mission/HITL UI, cross-process locks for the general task board; therefore `0.3.0-beta` is not released.
