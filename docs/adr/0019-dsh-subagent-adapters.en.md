> [中文](0019-dsh-subagent-adapters.md) | English

# ADR-0019: DSH Subagent Worker/Evaluator Adapters

- Status: Accepted
- Date: 2026-12-20
- Milestone: M2 main body, fourth slice (following ADR-0017/0018)

## Background

The MissionDriver from ADR-0017 only carries deterministic in-process `FunctionWorkerAdapter`/`FunctionEvaluator`; a real runtime needs to connect DSH's subagent service to worker/evaluator nodes. DSH provides `ctx.subagents.startActivation({provider,label,name,prompt,parent,delivery,...})` (`@deepseek-ai/dsh-subagent`), returning `{childId,name,messageId?,result,dispose}`, where `result` resolves to `{output:ContentBlock[], structured?, diagnostic?, stopReason}`. This ADR delivers adapters that do not import any `@deepseek-ai/*` runtime dependencies; both the service and the parent agent are injected by the caller.

## Interfaces and Behavior

Add `src/mission/dsh-subagent-adapter.js` (exported from `src/index.js`):

### DshSubagentWorkerAdapter

- Constructor: `{id?, subagents, parent, provider='spawn', name?, label='cairnline-worker', delivery='caller', agentOptions?, signal?, promptBuilder?}`; requires `subagents.startActivation` to be a function and `parent` to exist.
- `run({missionId,task,attempt,handoff,runtime,effects})`:
  - The default prompt includes missionId, task.id, task.goal; if handoff is passed in (derived by MissionDriver from the previous attempt before claim), it also appends `formatHandoff(handoff)`;
  - Calls `startActivation({provider,label,prompt,parent,delivery,name?,agentOptions?,signal?})`, with default `delivery:'caller'` (the caller waits for the result and does not notify the parent);
  - Awaits `activation.result`; if `stopReason` exists and is not `completed`, throws `SUBAGENT_FAILED` (with stopReason/diagnostic);
  - On success: if `structured` is an object containing any of the fields `output`/`checkpoint`/`handoff`, normalize directly to those fields; otherwise concatenate the `output` text blocks or use structured as-is as `output`, and set checkpoint to `{sessionSeq:0, childId}` (if childId exists);
  - **Regardless of success or failure**, `finally` calls `activation.dispose?.()` to release the activation (cleanup errors do not override the original result/exception).
- Still implements the MissionDriver worker interface; a `SUBAGENT_FAILED` thrown by the worker is treated as transient by the Driver by default (setting `classification='permanent'` on the error terminates it).

### DshSubagentEvaluator

- Constructor: `{id?, subagents, parent, provider='spawn', name?, label='cairnline-evaluator', delivery='caller', agentOptions?, signal?, artifacts?, promptBuilder?}`.
- `evaluate({missionId,task,attempt,...})`:
  - The default prompt requires an independent judgment of whether the task is complete, returning only JSON `{verdict:'pass'|'fail', evidence:[{hash,...}], reason}`; the prompt includes task.goal, attempt.output/handoff/checkpoint;
  - Prefers `result.structured`; otherwise extracts JSON from the final text (supports ```json code blocks or first/last `{}` extraction);
  - If `verdict` is not pass/fail or JSON cannot be parsed → `INVALID_EVALUATION`;
  - When `verdict:'pass'` but there is no valid evidence: if `artifacts` (ArtifactStore) is configured, store the evaluator output and generate `sha256:<hex>` evidence; otherwise use the output text's `sha256Hex` to generate synthetic `sha256:<hex>` evidence (when no store is configured, MissionRuntime only checks for a non-empty hash);
  - Also disposes in `finally`; a non-completed stopReason → `SUBAGENT_FAILED`.

### Integration with MissionDriver/MissionRuntime

- Both adapters can be passed directly to `MissionDriver.runUntilIdle`; the worker agent result is stored in attempt.output/checkpoint/handoff, and the evaluator result is validated via `recordEvaluation` and then persisted;
- MissionDriver generates the handoff before claim, so a retried worker activation prompt includes the previous attempt's failure/completed/remaining/decision/evidence/checkpoint summary (ADR-0018);
- When used with `ArtifactStore`, the evaluator's synthetic pass evidence passes the artifact hash validation in `recordEvaluation`.

## Evidence

- `tests/dsh-subagent-adapter.test.js` (4/4): worker structured result + prompt includes task/handoff + parameters/disposal; worker text block concatenation + non-completed throws `SUBAGENT_FAILED` and still disposes; evaluator parses structured/fenced JSON, uses ArtifactStore to synthesize real artifact evidence when pass has no evidence, passes through explicit evidence, rejects invalid verdict, disposes each time; MissionDriver + DSH adapters end-to-end (first failure, retry worker prompt carries handoff, second pass, artifact evidence passes validation, task completes).
- `evals/suites/m2-dsh-adapters.mjs` → `evals/reports/m2-dsh-adapters.{json,md}` (4/4).
- Full repository tests 68/68 (original 64 + 4); other eval suites remain passing.
- **Test scope note**: Uses `FakeSubagents` to simulate the DSH-documented activation shape (`startActivation` returns `{childId,name,result,dispose}`, result is `{output,structured?,diagnostic?,stopReason}`); integration runs through `ctx.subagents` in a real DSH host have not yet been performed. Real startup/capacity/permissions/tenancy etc. are handled by the DSH subagent service.

## Explicitly Not Implemented / Follow-up

- Real DSH host integration and long-running task tests with real providers (requires passing in `ctx.subagents`/parent agent, or having a plugin automatically wire up the adapters);
- The activation's child session is not yet automatically bound to the mission budget envelope (DSH subagent sessionId/childId mapping needs to be handled by the caller or a follow-up plugin);
- Automatic protection of the evaluator's independent budget sub-account, automatic tool→EffectLedger interception, git validation of workspaceCommit, artifact quota/GC, background auto-scheduling, parallel DAG, merge queue/containers/HITL are still not implemented;
- Still no exactly-once guarantee; DSH subagents themselves may produce external side effects, which workers must account for with `runToolEffect` and handle according to EffectLedger rules on recovery.
