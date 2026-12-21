> [中文](0024-budget-exhaustion-blocks-mission.md) | English

# ADR-0024: Auto-block Mission on Budget Exhaustion (evaluator-budget-exhausted / budget-exhausted)

- Status: Accepted
- Date: 2026-12-20
- Milestone: M2 main body part nine (completing the budget-exhaustion runtime action of ADR-0005/ADR-0023)

## Background

ADR-0023 makes execution/evaluation sub-accounts reject over-budget reservations in enforce mode, but `llm/stream` only throws `CAIRNLINE_BUDGET_EXHAUSTED`, and MissionRuntime still shows `running`; the scheduler/operator cannot tell from the mission state that it has been blocked by budget. This ADR automatically sets the mission to `blocked(reason)` in the plugin `llm/stream` reservation-failure path.

## Implementation

### 1. MissionRuntime internal budget blocking

- Add `blockMissionForBudget(missionId, {reason='budget-exhausted', details=null, at})`:
  - Only appends a `mission.blocked` event to missions in `running` / `paused` / `verifying` (`actor:'budget-guard'`, with `reason` and `details`); already blocked or terminal (completed/failed/cancelled) missions are not overwritten and the current mission is returned directly; returns null if it does not exist;
  - Unlike manual `blockMission`, it does not require a caller `expectedRevision` (internal system event, generated under single-writer ordering); the event is still persisted in `mission/events.jsonl` and restored on reload;
  - `_apply('mission.blocked')` saves `blockedReason` and `blockedDetails`; `mission.resumed` clears both (manual/workflow `resume` must carry expectedRevision).
- `cairnline_workflow`: `status` output adds ` blockedReason=<reason>` (only when blocked); action adds `resume` (calls `resumeMission`, requires expectedRevision) to resume after a manual budget increase.

### 2. Plugin `llm/stream` reservation failure → block mission

- When `ledger.reserve` returns `!ok`, before throwing the original `CAIRNLINE_BUDGET_EXHAUSTED`:
  1. Resolve the involved mission/role:
     - `scopeAccountId` matches `mission:<id>:execution|evaluation` → take missionId and role directly;
     - or take missionId from the `mission:<id>:total` prefix of `scopeAccountId`;
     - otherwise look up from sessionId via `missionCoordinator.missionIdForSession` / `roleForSession` (covers the case where the session's own limit or an aux sub-limit is rejected first).
  2. If in `evaluator` role → reason=`evaluator-budget-exhausted`; otherwise reason=`budget-exhausted`;
  3. Call `missionRuntime.blockMissionForBudget(missionId, {reason, details:{bucket,scopeAccountId,accountId,sessionId,purpose}})` ;
  4. Continue throwing the original error (error message/recovery hint unchanged); exceptions inside the blocking hook are caught and never mask the original budget rejection.
- **Role parent-chain fix**: the mission attach logic of `llm/stream` previously forced the parent of `session:<id>` to `mission:<id>:total` on every call, causing sessions already bound to `mission:<id>:evaluation` / `:execution` to be pulled back to total (breaking the role boundary of ADR-0023). This ADR fixes it: if the session is already attached to any sub-account under `mission:<id>:` (including role children), do not reparent; only attach total to sessions not yet attached to that mission.
- **advisory mode**: reserve does not reject, so blocking is not triggered; the ledger still records over-limit reservations (ADR-0011).

## Evidence

- `tests/budget-blocks-mission.test.js` (4/4):
  1. `blockMissionForBudget` blocks running with reason/details, JSONL reload restores, repeated blocking keeps the first reason, `resumeMission` clears reason/details, cancelled/nonexistent missions are not blocked;
  2. enforce + roleBudgets: LLM reservation on an evaluation-bound session exceeds 150 tokens → throws `CAIRNLINE_BUDGET_EXHAUSTED`, mission state `blocked blockedReason=evaluator-budget-exhausted`, event details scope=`mission:m-eval:evaluation`, bucket=tokensIn, sessionId=eval-stream;
  3. enforce: execution session exceeds 850 tokens → `blockedReason=budget-exhausted`, scope=`mission:m-exec:execution`;
  4. advisory: over-limit evaluation stream still settles successfully and returns usage, mission stays `running` with no blockedReason.
- `evals/suites/m2-budget-blocks.mjs` → `evals/reports/m2-budget-blocks.{json,md}` (4/4).
- Full repository tests **83/83** (original 79 + 4 from this ADR); other eval suites remain passing.

## Explicitly Not Implemented / Follow-up

- Automatic unblock/retry scheduling: after budget is replenished, a manual or workflow `resume` (with expectedRevision) is currently required; there is no automatic retry or notification yet;
- If the mission has no bound session/role record when budget exhaustion triggers, it will not be blocked (only the original error is thrown); other non-`llm/stream` budget rejection paths (e.g. future tool/embedded calls) are not yet wired to blocked;
- Evaluator permission isolation, workflow tool authorization policy, artifact reference pinning/automatic GC, background scheduling, parallel DAG, merge queue, HITL, and real DSH host + real provider end-to-end remain follow-up work.
