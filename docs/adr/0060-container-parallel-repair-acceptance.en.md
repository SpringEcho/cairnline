> [中文](0060-container-parallel-repair-acceptance.md) | English

# ADR-0060: End-to-End Acceptance of Parallel Repair in QEMU microVM Container Edition (M3 Exit Criteria)

- Status: Accepted; Date: 2026-12-20; Milestone: M3 `0.3.0-alpha.0`

## Implementation

- `QemuWorktreeWorkerAdapter({backend, script, worktreeManager, baseRef, id})` (exported from `src/mission/qemu-container.js`):
  1. Creates an independent host worktree/branch per attempt;
  2. Uses `QemuContainerWorkerAdapter(syncWorktree:true)` to inject a text snapshot of the worktree into the guest `/workspace`; simplifies the input task/attempt to `{id,goal}`/`{id,epoch}` for guest parsing;
  3. The guest modifies `/workspace` inside the container and returns changes via the JSON envelope `files`; the host validates safe paths and writes them back to the worktree;
  4. `WorktreeManager.commitWorktree` commits in the host worktree and returns `output:{...,branch,commit,worktreePath}`, which can be directly auto-enqueued by `MissionDriver.runParallel({mergeQueue})`.
- `scripts/m3-qemu-parallel-repair-smoke.mjs`: temporary real git repo + 4 tasks (a writes a.txt, b writes b.txt, c/d modify shared.txt to create a conflict) → `runParallel(concurrency=2)`, each task with an independent QEMU microVM worker + independent worktree/branch → automatic MergeQueue drain + resolver resolves the shared.txt conflict to `value=resolved-c+d` → verifies integration branch files and that the primary worktree is unchanged.

## Measured Results

- `smoke:qemu-parallel-repair --runtime-dir <runtime-dir>/qemu-offline-bundle` (QEMU TCG microVM, no Docker/WSL/admin, diskless, `-nic none`):
  - **PASS 8/8 checks**: qemuRuntimeAvailable, fourMicroVmWorkersCompleted, boundedParallelismObserved, fourIndependentCommitsAndBranches, autoMergeQueueIntegratedFour, conflictResolved, mergedFilesPresent, primaryWorktreeUntouched;
  - mission `completed`, steps=4, maxConcurrent=2, 4 independent branches/commits, all 4 branches integrated, pending=0;
  - resolver called 1 time (`d:att_…:shared.txt`), integration `shared.txt=value=resolved-c+d`, `a.txt=from-a`, `b.txt=from-b`; primary worktree still `shared.txt=value=base`, with no a/b files.
  - Report: `evals/reports/m3-qemu-parallel-repair.{json,md}`.

## Still Incomplete (Other M3 Items)

- Bundled local small model + real inference;
- Real driver completion write-back for conflict missions, HITL automatic notification/approval;
- Cross-process locking and lease protocol for the generic task board/ledger;
- Installation acceptance from the release zip on another brand-new clean machine with no cache and no network;
- Comprehensive M3 restart-and-resume acceptance, M3 acceptance report, and `0.3.0-beta` release;
- The container edition uses only deterministic guest shell scripts (not an LLM), and the worker inside the microVM is still root (isolated within a diskless, networkless VM); QEMU provisioning still requires installer distribution outside the release zip.
