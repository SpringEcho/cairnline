# M3 QEMU worktree roundtrip smoke

- generated: 2026-12-20T13:31:50.983Z
- result: **PASS**

| Check | Result |
|---|---|
| guestReceivedWorktreeSnapshot | PASS |
| sharedFileSyncedToHost | PASS |
| newFileCreatedInHost | PASS |
| dotGitExcluded | PASS |

- shared.txt: `value=guest`; new.txt: `created-in-vm`; files=shared.txt,new.txt

> Real QEMU microVM guest; guest returns changed files explicitly in JSON envelope and host applies them only when syncWorktree:true; .git/node_modules/binary files are not injected.
