> [中文](0021-automatic-tool-effect-interception.md) | English

# ADR-0021: Automatic Tool→EffectLedger Interception and Attempt Session Binding

- Status: Accepted
- Date: 2026-12-20
- Milestone: M2 main body, sixth slice (following ADR-0017/0019)

## Background

ADR-0017's `runToolEffect` requires explicit invocation by the tool itself; ADR-0019's `DshSubagentWorkerAdapter` also does not yet know the correspondence between childId and attempt after starting an activation, so real DSH tool calls cannot be automatically associated with a task attempt's side-effect ledger. This ADR delivers an interceptor that can be plugged into the DSH `tools/execute` wrapping layer, as well as attempt→child session binding.

## 1. Attempt Session Binding (`src/mission/runtime.js`)

- New event `attempt.session_bound`: `bindAttemptSession(attemptId, sessionId, {at})` validates that the attempt exists and is `active`, and updates `attempt.sessionId` (no-op if identical; persisted in a new event, replayable).
- New `findActiveAttemptBySession(sessionId)`: scans for an attempt with `status==='active'` and matching `sessionId`, returning a deep copy or null.
- `DshSubagentWorkerAdapter`: after `startActivation` returns and before awaiting the result, if the caller passes `runtime` and `attempt`, automatically execute `runtime.bindAttemptSession(attempt.id, activation.childId)`; thereafter, DSH tool calls from that child session can be attributed by the interceptor to the corresponding mission/task/attempt. After failure/commit it is no longer active, and the interceptor skips it automatically.

## 2. Automatic Tool Interceptor (`src/mission/tool-effect-interceptor.js`)

- `createToolEffectInterceptor({runtime, effects=runtime.effects, sideEffectForTool?, sessionIdForExec?, toolCallIdForExec?})` returns `async (exec, next) => result`, which can be used directly as a DSH `tools/execute` waterfall listener (exec shape: `{name, arguments, callId, agent:{session:{id}}}`; next returns a `ToolExecutionResult` of `{isError, value?, content?, error?}`).
- Flow:
  1. Resolve sessionId from exec; no session / no active attempt → call `next()` directly;
  2. `sideEffectForTool(exec.name, exec, attempt)` (default: known read-only tool set read/glob/grep/web_search/web_fetch/skill/todo_write/cairnline_tool_search/cairnline_budget/cairnline_mission → `none`; everything else conservatively `non-idempotent`); `none` → call next directly; callers can use a classifier to mark write etc. as `idempotent`;
  3. Call `effects.beginIntent({missionId,taskId,attemptId,tool,argsDigest:argsDigest(exec.arguments),sideEffect,toolCallId})` — **write intent first, then `next()`**;
  4. If beginIntent returns replayed:
     - Status `intent` and sideEffect=`idempotent`: allow continuation (idempotent retry after a crash, reusing the same intent record);
     - Status `unknown`: throw `EFFECT_UNKNOWN`, do not execute next;
     - Status `intent` and non-idempotent: throw `EFFECT_UNRESOLVED`, do not execute next;
     - Already committed/failed/compensated: throw `EFFECT_REPLAYED`, do not re-execute;
  5. `const result = await next()`: if `result.isError === true` → `effects.fail(effect.id,{reason: result.error.message/code})`, return result as-is; otherwise `effects.commit(effect.id,{resultDigest:`sha256:${sha256Hex(stableStringify(result.value ?? result.content ?? result))}`})`, return as-is;
  6. next throws → if effect is still intent, `effects.fail(...)` then rethrow as-is.
- The interceptor does not rewrite arguments/results; does not swallow tool errors; does not promise exactly-once (only guarantees intent-first, success/failure recording, rejection of unknown/committed replays, and compensability).
- **Wiring status**: delivered and tested as a library-level helper; not yet hooked into the live plugin's `tools/execute` listener (the current live plugin has no host-wide MissionRuntime instance or attempt mapping). In the future, when assembling the Mission Runtime plugin, simply register `createToolEffectInterceptor({runtime})` as `ctx.on('tools/execute', interceptor)`; the listener signature/order needs to be confirmed against the DSH `tools/execute` documentation.

## 3. Evidence

- `tests/tool-effect-interceptor.test.js` (4/4):
  1. intent-before-next (observing effects as intent inside next), successful commit/resultDigest, same callId replay `EFFECT_REPLAYED` with next not executed again;
  2. ToolExecutionResult.isError → failed record and returned as-is; throw → failed and rethrown; pre-set unknown → `EFFECT_UNKNOWN`; pre-set unresolved non-idempotent intent → `EFFECT_UNRESOLVED`; in the latter two cases next is not executed;
  3. Non-mission session, read-only tools, committed attempt are not recorded/intercepted; binding a non-active attempt throws `ATTEMPT_NOT_ACTIVE`;
  4. `DshSubagentWorkerAdapter` automatically binds childId='child-77', and the interceptor routes a write effect from the child session to that attempt; after re-binding to child-88, the old session is no longer active and the new session resolves to the same attempt.
- `evals/suites/m2-tool-effects.mjs` → `evals/reports/m2-tool-effects.{json,md}` (4/4).
- Full repository tests **75/75** (original 71 + 4 from this ADR); other eval suites remain passing.

## 4. Explicitly Not Implemented / Follow-up

- **Live plugin `tools/execute` wiring**: requires the plugin host to create/expose MissionRuntime and register the interceptor at `ctx.on('tools/execute', ...)`; currently only the library-level interceptor and tests are delivered, and live automatic accounting is not claimed to be in effect.
- Real DSH host integration tests (real `ctx.subagents`/tool pipeline), ACP/CLI/container adapters;
- Evaluator budget sub-account protection, artifact reference pinning/automatic GC, background automatic scheduling loop, parallel DAG, merge queue, HITL;
- EffectLedger has no reference graph/GC; tool results are not cached on `EFFECT_REPLAYED`, so callers must handle replay errors or use idempotent tools.
