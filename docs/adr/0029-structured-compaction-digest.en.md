> [中文](0029-structured-compaction-digest.md) | English

# ADR-0029: Structured Compaction Summary Backend (Deterministic, Budget-Constrained)

- Status: Accepted
- Date: 2026-12-20
- Milestone: M2 main body, fourteenth slice (M2 deliverable: structured compaction backend)

## Background

DESIGN §9.5 requires structured compaction artifacts to include: structured handoff (goal, constraints, completed, pending, decisions and reasons, file/command status, next steps, pitfalls) + machine-derived facts (workspace diff, test results, task board, budget balance) + evidence references (seq, artifact hashes), while keeping the recent tail verbatim. Previously there was only token calibration and Handoff text, with no structured, budgetable compaction summary.

## Implementation (`src/mission/structured-compactor.js`)

- `buildStructuredCompaction(input)`: deterministic (same input, same output), does not call an LLM, does not modify the session.
  - Input: `mission`, `tasks`, `attempts`, `evaluations`, `tailMessages`, `keepTail`, `maxTokens`, optional handoff fields (`constraints`/`decisions`/`filesAndCommands`/`nextSteps`/`pitfalls`), `workspace`/`tests`/`budget` machine facts, `evidenceRefs`/`artifacts`.
  - Output: `summary` (`[Structured compaction]` plain text), `includedSections`/`omittedSections`/`sections`, `evidenceRefs`, `retainedTail`, `tokensBefore`/`tokensAfter`/`savedTokens`, `maxTokens`, `keepTail`, `overBudget`, `stablePrefix`, `volatileSuffix`.
  - Structured section order is fixed: Goal → Mission state → Constraints → Completed → Pending → Decisions and reasons → Files and command status → Machine-derived facts → Evidence references → Next steps → Pitfalls → Recent tail (verbatim).
  - **Machine-derived facts**: `tasks: id:status@attemptCount,...`, attempts (id/task/epoch/status/worker), evaluations (task/attempt/verdict/reason), evidence count; optional workspace/tests/budget text.
  - **Evidence references**: collected from evaluations[].evidence (`hash` or `ref`) and explicit `evidenceRefs`/`artifacts`, deduplicated; never dropped.
  - **Tail retention**: takes only the last `keepTail` complete messages (`role: content`, multimodal blocks take text) and keeps them verbatim; `keepTail=0` omits the tail section.
  - **Budget**: estimated with `cjkAwareCount`. Mandatory: header, Goal, Mission state, Machine-derived facts, Evidence references, and tail; the remaining sections are added whole until exceeding `maxTokens`, and any that exceed are listed in `omittedSections`. If the mandatory content itself exceeds the budget, `overBudget=true` is reported honestly (the tail is not truncated); `tokensBefore` is estimated from the original goal+tail+files/commands text, and `savedTokens = max(0, before-after)`.
  - `stablePrefix` contains only header+Goal+Mission state (stable prefix); `volatileSuffix` is the verbatim tail, so caches/compilers can place volatile content last.
- `buildMissionCompaction(runtime, missionId, options)`: builds the summary from mission/tasks/attempts/evaluations obtained via `MissionRuntime.getState`; returns null if the mission does not exist; does not modify the mission revision.
- Both functions are exported from `src/index.js`.

## Evidence

- `tests/structured-compactor.test.js` (4/4): structured sections/machine facts/evidence deduplication/determinism/verbatim tail; with maxTokens=140, the huge `files`/`nextSteps` are omitted while facts/evidence/tail are retained (tokensAfter=92, saved=1585); keepTail takes only the latest complete messages and 0 omits the tail; runtime integration obtains completed state, done task, pass evaluation, evidence=sha256:feed, revision unchanged, missing returns null.
- `evals/suites/m2-structured-compaction.mjs` → `evals/reports/m2-structured-compaction.{json,md}` (4/4).
- Full-repository tests **101/101** (original 97 + 4 from this ADR); other eval suites remain passing.

## Explicitly Not Implemented / Follow-up

- This ADR provides the **summary generator/backend core**, not yet registered as a DSH `CompactionEngine` service replacing `compaction-basic` in a real DSH host (requires wiring into `ctx.compaction`'s `compactIfNeeded`/`compactNow`/`compactRegion`, transaction locks, and checkpoint message replacement, plus real-host integration tests);
- The current summary is deterministic machine-derived + passed-in fields, with no LLM-written free-form summary; model-side handoff fields are provided by the caller (worker/evaluator handoff/structured output);
- Does not automatically retrieve the compacted original text from session seq queries (to be provided by future session query/DSH integration); the basic dashboard is in ADR-0030; end-to-end hard-kill recovery in a real host is still pending.
