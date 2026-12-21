> [中文](0020-workspace-git-verification-and-artifact-gc.md) | English

# ADR-0020: workspaceCommit Git Verification and ArtifactStore Retention Policy/GC

- Status: Accepted
- Date: 2026-12-20
- Milestone: M2 main body, fifth slice (following ADR-0018/0019)

## Background

ADR-0018 only stored `checkpoint.workspaceCommit` as a string without verifying whether that commit actually exists in the workspace repository; ArtifactStore also had no quota or cleanup capability, so it would grow without bound over long runs. This ADR closes these two gaps of "reference validity / resource reclaimability."

## 1. Workspace Git Verification (`src/mission/workspace.js`)

- `verifyGitCommit(workspaceDir, commit, {timeoutMs=5000, git='git'})`:
  - commit must be a 1–256 character string, must not start with `-`, and must not contain whitespace/NUL (to prevent argv option injection); `workspaceDir` must exist;
  - executes `git -C <workspaceDir> cat-file -e <commit>^{commit}` (`spawnSync`, argv array, stdio ignore, 5s timeout); status 0 is treated as existing; supports full/abbreviated commits and commit-ish such as `HEAD`, but must resolve to a commit object (`^{commit}`);
  - does not access the network; only proves that the commit object is reachable/resolvable in the local repository object store, not that the workspace is clean or that diff/artifacts match that commit.
- `resolveGitHead(workspaceDir)`: `git rev-parse --verify HEAD^{commit}`, returns a 40/64-character hexadecimal hash or null.
- `workspaceVerifier(workspaceDir)` returns `commit => verifyGitCommit(...)`.
- **MissionRuntime wiring**: the constructor accepts an optional `workspaceDir` (automatically uses git verification) or a custom `workspaceVerifier(commit)` function. `_verifyCheckpoint` verifies before writing `attempt.submitted`: if `checkpoint.workspaceCommit` is non-empty, it must be a verifiable string and the verifier must return true, otherwise it throws `CHECKPOINT_CORRUPT`, **writes no event, and the attempt remains active**. When workspaceDir/verifier is not configured, behavior is consistent with ADR-0018 (compatible with existing tests).
- Evidence: a real temporary git repository (init/config/commit) verified valid full/abbreviated/HEAD commits, unknown hashes, `--help`, `-n`, strings with semicolons, and missing directories all as expected; MissionRuntime, after rejecting an invalid workspaceCommit, can still submit a valid commit and complete evaluation; a custom verifier is also adopted.

## 2. ArtifactStore Retention and GC (`src/mission/artifacts.js`)

- The constructor accepts configurable `maxAgeMs` and `maxBytes` (default null).
- `stats()`: `{count,totalBytes,oldestCreatedAt,newestCreatedAt,maxAgeMs,maxBytes}` (size comes from the blob file, time comes from meta.createdAt).
- `delete(ref)`: deletes the blob and meta; returns whether any file was deleted; an invalid ref returns false; repeated deletion is idempotent and returns false.
- `gc({maxAgeMs?,maxBytes?,now?,dryRun?})` (defaults to the constructor configuration; `now` defaults to the clock):
  1. First by age: artifacts where `createdAt` exists and `now - createdAt > maxAgeMs` are marked for deletion (strictly greater than, boundary retained);
  2. Then by byte quota: the remaining artifacts are marked one by one in createdAt order from oldest to newest (missing createdAt is treated as oldest) until `totalBytes <= maxBytes`;
  3. `dryRun:true` only returns the list to be deleted without deleting; after actually performing deletion, returns `{removed, removedCount, freedBytes, remainingBytes, remainingCount, dryRun, maxAgeMs, maxBytes, now}`.
- **Caller responsibility**: the current ArtifactStore has no reference graph/pinning mechanism and does not know which blobs are still referenced by live checkpoint/evidence; GC is an explicit management operation, and callers must ensure on their own that in-use artifacts are not deleted. There is not yet automatic scheduled GC, nor is the quota enforced at put time.
- Evidence: 3 artifacts (3/11/5 bytes, created at 1000/2000/3000) at now=3500, maxAgeMs=1500: dry-run only reports the old artifact and does not delete; actual gc deletes the oldest, frees 3B, and retains 16B; with maxBytes=5, it deletes 2 more oldest-first, leaving 5B; delete is idempotent, and stats returns to zero.

## 3. Verification and Tests

- `tests/workspace-gc.test.js` (3/3).
- `evals/suites/m2-workspace-gc.mjs` → `evals/reports/m2-workspace-gc.{json,md}` (4/4).
- Full repository tests **71/71** (original 68 + 3 from this ADR); other eval suites remain passing.

## 4. Explicitly Not Implemented / Follow-up

- Reference graph and "pinning" (artifacts referenced by live checkpoint/evidence are not GC'd), automatic GC scheduling, soft quota warnings, compression/encryption, multi-replica/remote artifacts;
- Verification of the correspondence between workspaceCommit and the actual workspace file state/diff/artifact (currently only verifies that the commit object exists);
- Automatic binding of child session budgets, automatic tool→effect interception, evaluation sub-account budget protection, real DSH host integration and real provider tasks, ACP/CLI/container adapters, background automatic scheduling, parallel DAG, merge queue, and HITL are still not implemented.
