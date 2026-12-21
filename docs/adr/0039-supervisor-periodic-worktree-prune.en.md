> [中文](0039-supervisor-periodic-worktree-prune.md) | English

# ADR-0039: MissionSupervisor tick integrates periodic worktree cleanup (M3 slice 8)

- Status: Accepted; Date: 2026-12-20; Milestone: M3 `0.3.0-alpha.0` in progress

## Implementation

- `MissionSupervisor({runtime, ..., worktreeManager?, worktreeMaxAgeMs=0, deleteWorktreeBranches=true})`.
- `tick()` after `recoverOrphans({now})`, if `worktreeManager` is provided:
  - activeIds = attempt ids whose current runtime status==='active' (reclaimed stale attempts no longer protect);
  - calls `worktreeManager.pruneStale({activeIds, now, maxAgeMs: worktreeMaxAgeMs, deleteBranches: deleteWorktreeBranches})`;
  - returns the new `prunedWorktrees: {removed, kept, removedIds, keptItems}`; null when no manager is provided.
- Does not touch the main checkout / integration worktree (guaranteed by pruneStale); does not change mission status or driver results.
- Evidence: `tests/supervisor-prune.test.js` 3/3; `evals/suites/m3-supervisor-prune.mjs` 3/3 → `evals/reports/m3-supervisor-prune.{json,md}`; full-repo tests 135/135.

## Not Implemented

- Plugin/host automatic scheduled startup of the supervisor timer and multi-instance locking still absent; self-contained container runtime/actual execution/adapter, local small models + external API, conflict task/HITL automatic orchestration, and generic task board cross-process locking still to be done.
