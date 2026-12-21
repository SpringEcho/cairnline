> [中文](0022-plugin-workflow-and-live-effect-wiring.md) | English

# ADR-0022: Plugin-level MissionRuntime wiring, cairnline_workflow tool, and live tools/execute interception

- Status: Accepted
- Date: 2026-12-20
- Milestone: M2 main body part seven (following ADR-0016–0021)

## Background

The MissionRuntime / EffectLedger / MissionDriver / DSH subagent adapters / tool-effect interceptor from ADR-0016–0021 were previously all library-level modules: the live plugin did not instantiate MissionRuntime, did not attach the interceptor to `tools/execute`, and had no entry point for driving missions from the DSH tool layer. This ADR wires these components into the plugin runtime.

## Plugin wiring

### 1. MissionRuntime instance

- `apply(ctx, rawConfig)` creates `missionRuntime = new MissionRuntime({ file: path.join(dataDir,'mission','events.jsonl'), budgetCoordinator: missionCoordinator })`.
  - The event log is independent of the budget ledger `ledger/events.jsonl`; the directory is created automatically by JsonlLog on write;
  - It automatically owns an `EffectLedger` that shares the same JSONL;
  - `createMission` automatically opens `mission:<id>:total` in the ledger;
  - When `claimTask` is given a sessionId, it binds the execution session to the mission envelope via MissionBudgetCoordinator (and persists `missions.json`).
- Lifecycle: when the plugin reloads and re-instantiates MissionRuntime, it replays the same JSONL to restore mission/task/attempt/effect state; existing budget ledgers/bindings are unaffected.

### 2. Automatic effect interception on live `tools/execute`

- `ctx.on('tools/execute', createToolEffectInterceptor({ runtime: missionRuntime }))`.
- On every DSH tool dispatch:
  - Look up `missionRuntime.findActiveAttemptBySession` by `exec.agent.session.id`;
  - Only when that session is the bound session of an **active attempt** is an effect recorded (intent-before-next, success commit+resultDigest, isError/throw failed, replay/unknown/pending rejection see ADR-0021);
  - Ordinary sessions not bound to a mission or without an active attempt are passed straight through via `next()` (zero behavior change).
- The `claim` action of `cairnline_workflow` passes the calling agent's sessionId to `claimTask` by default, so an agent can claim a task in its own session, and subsequent tool calls in that session are automatically counted into the corresponding attempt's EffectLedger (read-only tools are not recorded by default).

### 3. `cairnline_workflow` tool

New own core tool (`CAIRNLINE_OWN_TOOLS`/`DEFAULT_CORE_TOOLS` include `cairnline_workflow`), actions:
- `create` `{missionId,goal}` → MissionRuntime.createMission (draft);
- `plan` `{missionId,tasks,planVersion?,expectedRevision?}` → acceptPlan (validates DAG);
- `arm`/`start`/`cancel` `{missionId, expectedRevision}` → CAS state transitions;
- `claim` `{missionId,taskId,workerId?,sessionId?,ttlMs?}` → claimTask; sessionId defaults to the calling agent's session; returns attemptId/epoch/session/lease;
- `submit` `{attemptId,epoch,output?,checkpoint?,handoff?}` → submitAttempt;
- `evaluate` `{missionId?,taskId,attemptId,epoch,evaluatorId?,verdict,evidence?,reason?}` → recordEvaluation;
- `status` `{missionId}` → mission/tasks/attempts/evaluations summary (including revision);
- `recover` `{missionId?,now?}` → recoverOrphans and summarize recovered/effect unknown/retryable;
- `list` → id:status:revision of all missions.
- Output is rendered as a text summary; the tool itself does not bypass MissionRuntime's CAS/epoch/evidence validation.
- Note: the tool's `evaluate` allows the caller to submit arbitrary evaluatorId/verdict/evidence; permission isolation for independent evaluators, evaluation budget sub-accounts, and policy constraints remain future work, and this tool must not be treated as proof that independent evaluation has been completed.

### 4. Compatibility with existing behavior

- Sessions that have not claimed any mission task: the `tools/execute` interceptor passes straight through; `tools/pre-execute` policy, budget recording, `cairnline_tool_search/activate`, `cairnline_budget`, and `cairnline_mission` behavior are unchanged.
- The tool set adds `cairnline_workflow` (an own tool, not part of the deny-list); noted in docs/DETAIL.
- No change to G1–G4 gate conclusions or the budget default advisory.

## Evidence

- New test cases in `tests/plugin.test.js` (15/15 passing): workflow create/plan/arm/start/claim → `tools/execute` listener exists and automatically records pwsh effect (mission/attempt/tool/sideEffect/resultDigest) → claim binds session to mission budget (budget summary shows missionAccount) → same callId replay `EFFECT_REPLAYED` and next does not execute → submit/evaluate/status completed.
- `evals/suites/m2-workflow-plugin.mjs` → `evals/reports/m2-workflow-plugin.{json,md}` (4/4):
  1. workflow lifecycle + budget binding;
  2. tools/execute automatic effect + replay rejection;
  3. non-mission session/read-only tools pass straight through, mission log has no effect/budget events;
  4. after claim with ttlMs=1, recover=1, task ready@1, second claim epoch=2; after cancel, tools/execute returns to pass-through.
- Full repository tests **76/76** (original 75 + 1 new plugin test case); other eval suites remain passing.

## Explicitly not implemented / future work

- **No end-to-end test with a real provider in a real DSH host** (currently using FakeCtx/FakeSubagents; live tools are registered/listeners attached, but real `ctx.subagents` and real running tool dispatch have not been exercised).
- Independent evaluator isolation and evaluation budget sub-account protection, permission policy for cairnline_workflow (who can create/cancel/evaluate/claim);
- Background automatic scheduler (currently requires explicit actions/external calls), parallel DAG, merge queue, container isolation, HITL;
- Artifact reference pinning/automatic GC, ACP/CLI/container worker adapters, real DSH subagent long-task driving (requires wiring `ctx.subagents`/parent to the Driver);
- The interceptor has no attribution for eval-only/aux tool calls (they have no active attempt binding and pass straight through).
