> [中文](0064-m3-restart-acceptance.md) | English

# ADR-0064: M3 Restart-Resume Comprehensive Acceptance + M3 Closure

- Status: Accepted; Date: 2026-12-20; Milestone: M3 `0.3.0-beta`

## Restart-Resume Acceptance `scripts/m3-restart-smoke.mjs`

Flow (real temporary git repo + persisted dataDir files):

1. Process A: MissionRuntime(file=mission/events.jsonl) creates mission `m3-restart`, two tasks a/b, arm/start; claim task a generates an active attempt (leaseTtlMs=500), does not submit, simulating a crash; meanwhile MergeQueue(queueFile) has already integrated the seed branch (integrated=1).
2. Process B: reopens MissionRuntime from disk (events replay produces the active attempt); `recoverOrphans({now+1000, missionId})` reclaims the expired attempt → orphaned, task returns to ready; submits a real git branch via worktree worker, `MissionDriver.runParallel({mergeQueue})` retries task a/b (epoch incremented) and auto-enqueues; queueFile lock/reload persists the merge.
3. Process C: reopens MissionRuntime and MergeQueue again, read-only projection verifies completed state and integrated records are persisted.

Result: **PASS 10/10 checks** (`evals/reports/m3-restart-resume.{json,md}`):

- eventsPersistedBeforeRestart, restartReplayedActiveAttempt, expiredAttemptRecoveredOrphan (old attempt orphaned), staleTaskRetriedWithNewEpoch (new attempt epoch=2 settled)
- bothTasksDoneAfterResume, reopenedRuntimeCompleted
- mergeQueuePersistedAcrossProcesses (before integrated=1 → after integrated=3), allBranchesMerged, filesInIntegration (a.txt=from-a, b.txt=from-b), primaryWorktreeUntouched

Boundaries: the worker/evaluator in this comprehensive script are deterministic in-process adapters (real git worktree/commit + real persisted files); real DSH headless host hard-kill recovery is covered by the ADR-0031 real-host smoke; real QEMU container worker execution is covered by the ADR-0056/0060 smoke.

## M3 Closure Status (`0.3.0-beta`)

Completed and committed: M3 parallel DAG driver, worktree/MergeQueue/queue lock, CLI worker, container detection/OCI adapter, supervisor lock/auto-recovery, ModelRouter/HttpModelAdapter, conflict escalation/conflict mission/HITL dashboard/notifications, QEMU microVM real container backend + offline bundle + release zip + worktree round-trip + container-based parallel fix acceptance, real local small-model inference, conflict mission real driver/HITL outbox/webhook, dataDir generic instance lock + lease/fencing, restart-resume comprehensive acceptance.

Installation acceptance on an independent physically clean machine has not yet been performed (release zip build, SHA-256, extraction into a fresh temporary directory, and real QEMU microVM smoke PASS 6/6 from the extracted directory have been completed). Other known boundaries: QEMU microVM is not an OCI/Docker image; guest worker is still root (isolated in a diskless/networkless/256MB microVM); TinyStories-260K is a real local GGUF small model but not an instruction-following assistant model; the M4 phase has passed real DeepSeek chat + Bailian embedding smoke (ADR-0074); completing a conflict mission does not automatically resolve git conflicts on its behalf (a real resolver/human is still required); the release zip is a 301MB external artifact not committed to git.
