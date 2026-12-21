> [中文](0031-host-recovery-acceptance.md) | English

# ADR-0031: Real DSH Host Hard-Kill Recovery Acceptance and M2 Closure

- Status: Accepted
- Date: 2026-12-20
- Milestone: M2 closure (after G1–G4, completing the real Host hard-kill recovery exit acceptance)

## Implementation: Plugin Startup Auto-Recovery

- `config.mission.autoRecoverOnStart` defaults to `true`.
- The plugin `apply` calls `missionRuntime.recoverOrphans({ now: Date.now() })` after constructing `MissionRuntime` and before registering tools/interceptors:
  - Only reclaims active attempts whose lease has expired (`attempt.orphaned` reason `lease-expired`, task returns to ready or failed if exhausted, associated unknown effects handled per ADR-0017); unexpired leases are unaffected;
  - Exceptions are caught and do not affect plugin loading;
  - Set `mission.autoRecoverOnStart:false` to disable, leaving it to explicit `recover`/`MissionSupervisor.tick`.
- Evidence: `tests/startup-recovery.test.js` 2/2 (with default enabled, `attempt.orphaned` + `task.ready` appear after apply; when disabled, remains active).

## Acceptance Instrument: `scripts/m2-recovery-smoke.mjs`

- Creates a temporary `DSH_HOME`/profile (`--from-default-profile headless`) and installs the local `@cairnline/bundle` using the real `dsh plugin add`; never touches the user profile/DSH_HOME.
- Starts a real DSH headless child process + a loopback scripted Messages provider (deterministic, no API key required; not a real API provider).
- The provider selects the next step based on **executed tool result markers** in the request history, so auxiliary LLM requests such as DSH automatic session titles do not consume script steps.
- Phase 1 (Host #1): the real model loop issues and DSH executes `cairnline_workflow`: create → plan → arm → start → claim (ttlMs 800, worker-session-1) → the next LLM request hangs; after the instrument confirms mission events contain `mission.started` and `attempt.started`, it sends `SIGKILL` to the child process (exit signal SIGKILL).
- Waits 1200ms for the lease to expire; Phase 2 starts a new DSH Host child process (new session): the plugin `apply`'s `autoRecoverOnStart` automatically marks the expired attempt orphaned **before any workflow tool call**; the script then only calls claim (epoch 2, worker-session-2) → submit (with recoveredAfterHostKill output and handoff) → evaluate (pass, evidence `sha256:aaa…`, evaluatorId mock-evaluator) → status → final text exit.
- The instrument records and asserts 9 items: host1Killed, preRestartActive, host2Completed, orphanRecovered, secondEpochClaimed, missionCompleted, taskDone (derived from pass evaluation, no separate task.done event), evaluationPassedWithEvidence, realWorkflowCalls.

## Acceptance Results (local run on 2026-12-20)

- Report: `evals/reports/m2-host-recovery.json` / `.md`; DSH 0.3.0-rc.2, Node v26.15.0, result **PASS (9/9 checks)**.
- Host #1 pid 27284: `SIGKILL`, exit/signal recorded as hard-killed; 6 mission events before the kill, including `mission.started`/`attempt.started`, no `mission.completed`.
- Host #2: exit 0; 13 mission events; `attempt.orphaned` (reason `lease-expired`); the two claims are `1:worker-session-1:mock-worker-1`, `2:worker-session-2:mock-worker-2`; `mission.completed`, task pass, evaluation `pass` with evidenceCount 1.
- False completion rate metrics: `completedTasks=1`, `passWithEvidence=1`, `passWithoutEvidence=0`, `falseCompletionRate=0`.

## Scope and Remaining Work

- This is a hard-kill recovery acceptance with a **real DSH headless host process + real Cairnline bundle loading + real DSH tool execution**; the LLM is a deterministic loopback scripted provider, not a real API provider, and does not measure model quality. Real provider A/B gate evidence for G3 remains in ADR-0014/0015.
- Startup auto-recovery only reclaims **expired** leases; unexpired leases must wait for expiry or be driven by `MissionSupervisor.tick`. The `MissionSupervisor` timer still does not start automatically (triggered by the host/caller); the multi-instance single-writer lock is still not implemented.
- The structured compaction summary backend (ADR-0029) is not yet registered as a DSH `CompactionEngine` seam; the dashboard (ADR-0030) is not yet embedded in a DSH Web client slot; both are independent backend/local read-only services delivered in M2, and integration with real host seams/slots belongs to a later version.
- M2 closure criteria: ADR-0010 G1–G4 have passed within their respective declared scopes (ADR-0013/0014/0015), the Mission Runtime slices ADR-0016–0030 have been delivered with test/fixture evidence, and real Host hard-kill recovery, false completion rate, and evidence requirements are accepted by this ADR; the version is bumped from `0.1.1-alpha.0` to **`0.2.0-alpha.0`**. See `docs/m2-acceptance.md` for the full M2 summary.
