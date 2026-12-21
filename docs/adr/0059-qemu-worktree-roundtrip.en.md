> [中文](0059-qemu-worktree-roundtrip.md) | English

# ADR-0059: QEMU microVM worktree snapshot input + guest file return (M3 container workspace loop)

- Status: Accepted; Date: 2026-12-20; Milestone: M3 `0.3.0-alpha.0`

## Implementation (`src/mission/qemu-container.js`)

- `collectWorktreeFiles(rootDir,{maxBytes=1MB})`: recursively collects UTF-8 text files (skips `.git`/`node_modules`/symlink/binary containing NUL/oversized files), returns `{name,data,mode}` (relative path posix).
- `applyWorktreeFiles(rootDir, files)`: only accepts safe relative paths (rejects absolute paths, `..`, `.git`, and paths that escape root after resolution); writes/overwrites host worktree, returns written list.
- `QemuContainerWorkerAdapter({...,syncWorktree?:boolean=false})`:
  - `run(input)`: if `input.worktreePath` is provided and the directory exists: collects snapshot as `worktreeFiles` and injects into guest `/workspace/**` (cpio builder automatically creates parent directories, `.git/node_modules` are not injected);
  - guest stdout JSON envelope may contain `files: {name: content}`; adapter returns `files`; only when `syncWorktree:true` does it call `applyWorktreeFiles` to write back to host worktree (default false, no automatic write).
- cpio injection fix: `workspace` is injected as a directory entry (S_IFDIR), parent directories are created automatically, avoiding `/workspace` becoming a regular file causing Not a directory.

## Evidence

- `tests/qemu-container.test.js` 6/6: added collect/apply (skips `.git/node_modules`/binary, rejects traversal/absolute/.git), adapter injects snapshot and `syncWorktree:true` writes back (default does not write).
- Real QEMU microVM smoke `scripts/m3-qemu-worktree-smoke.mjs --runtime-dir <runtime-dir>/qemu-offline-bundle`:
  - guest receives initial `/workspace/shared.txt=value=base`; guest writes `shared.txt=value=guest` and returns `files:{shared.txt,new.txt}` in JSON envelope;
  - host writes back only when syncWorktree:true: `shared.txt=value=guest`, `new.txt=created-in-vm`; `.git` not injected;
  - result **PASS 4/4 checks**: guestReceivedWorktreeSnapshot, sharedFileSyncedToHost, newFileCreatedInHost, dotGitExcluded; report `evals/reports/m3-qemu-worktree.{json,md}`.

## Still Incomplete

- Container-based parallel fix full e2e (multiple microVM parallel + MergeQueue auto-commit/conflict resolver) has not yet wired this return into a worker adapter returning commits/branches; currently the return is a file map, not a git commit/artifact format.
- Local small model bundled embedding/real inference, HITL automatic notification, generic task board/ledger lock, acceptance from release artifacts on another clean machine, M3 restart comprehensive acceptance, 0.3.0-beta are still incomplete.
