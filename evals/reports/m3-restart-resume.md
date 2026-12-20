# M3 restart/resume acceptance

- generated: 2026-12-20T14:13:21.388Z
- result: **PASS**

| Check | Result |
|---|---|
| eventsPersistedBeforeRestart | PASS |
| restartReplayedActiveAttempt | PASS |
| expiredAttemptRecoveredOrphan | PASS |
| staleTaskRetriedWithNewEpoch | PASS |
| bothTasksDoneAfterResume | PASS |
| mergeQueuePersistedAcrossProcesses | PASS |
| reopenedRuntimeCompleted | PASS |
| allBranchesMerged | PASS |
| filesInIntegration | PASS |
| primaryWorktreeUntouched | PASS |

- mission: completed, old attempt=att_93da44f94a6c43c0aba5:orphaned, new attempt=att_98170951220e4660a25f:settled epoch=2
- merge: beforeIntegrated=1, afterIntegrated=3, pending=0

> Deterministic in-process worker/evaluator (git worktree commits + real persisted files); real DSH host SIGKILL recovery is covered by ADR-0031 smoke; QEMU container real execution is covered by ADR-0056/0060.
