> [中文](0018-artifacts-and-structured-handoff.md) | English

# ADR-0018: Content-Addressed Artifact Store and Structured Handoff (Retry Context Reconstruction)

- Status: Accepted
- Date: 2026-12-20
- Milestone: M2 main body, third slice (following ADR-0016/0017)

## Background

The MissionRuntime from ADR-0016 saves checkpoint objects and requires pass evaluations to carry evidence with hashes, but it does not yet verify that these references actually exist; the MissionDriver from ADR-0017 also does not pass the previous Attempt's structured handoff to the next worker on retry. This ADR delivers a content-addressed artifact store, checkpoint/evidence verification, and structured Handoff, to avoid "referencing something that does not exist" or "retrying from scratch."

## 1. ArtifactStore (`src/mission/artifacts.js`)

- Content addressing: `put(content,{mediaType})` accepts Buffer/string/JSON-serializable objects; the sha256 hex digest is used as the blob filename, stored at `<dir>/sha256/<hex>`, with metadata at `<dir>/meta/<hex>.json`; identical content is deduplicated; writes use a temp file + rename for atomic persistence.
- Reference format: `sha256:<hex>`; `normalizeArtifactRef(ref)` is case-insensitive and validates hex; `get(ref)`, `verify(ref)` (re-reads bytes and recomputes sha256, detecting tampering), `has(ref)`, `list()` (returns ref/hex/size/mediaType/createdAt).
- Only provides content addressing and integrity verification; retention/capacity quota/encryption/compression and GC are not yet implemented (later).

## 2. MissionRuntime Verification

An `artifacts` (or `artifactStore`) can be passed at construction; when not passed, behavior is exactly the same as ADR-0016 (compatible with existing tests/usages that only store hash strings).

- **Checkpoint verification** (before `submitAttempt`; on failure no event is written and the attempt stays active):
  - checkpoint must be an object; `sessionSeq`, if present, must be a non-negative integer; otherwise `CHECKPOINT_CORRUPT`;
  - if an ArtifactStore is configured and `checkpoint.artifactRefs` is an array, each ref must satisfy `verify(ref) === true` (exists and byte hash matches), otherwise `CHECKPOINT_CORRUPT`.
- **Evidence verification** (in `recordEvaluation`, before writing `task.verifying`/`evaluation.recorded`):
  - first perform ADR-0016's "pass must have non-empty hash" check (`EVIDENCE_REQUIRED`);
  - if an ArtifactStore is configured, then run `verify` on each evidence.hash; if missing or hash mismatch, throw `EVIDENCE_NOT_FOUND` (task stays submitted, correct evidence can be resubmitted).
- output/checkpoint/handoff are still saved in attempt events; artifact files are independent of the JSONL log.

## 3. Structured Handoff (`src/mission/handoff.js`)

- `buildHandoff({mission,task,attempt,evaluations})` generates a schemaVersion 1 structured brief:
  - `missionId/taskId/goal/fromAttemptId/fromEpoch/attemptStatus/exitReason`
  - `output` (previous attempt output), `checkpoint`
  - `done / remaining / decisions / nextSteps / pitfalls` (from the same-named fields in the previous attempt's `handoff` object)
  - `failure`: the `{attemptId, reason, evaluationId}` of the attempt's last fail evaluation; null if pass
  - `evidenceRefs`: deduplicated set of evidence hashes from all evaluations of that attempt
  - `createdAt`
- `formatHandoff(handoff)` renders a compact deterministic Markdown section (Goal/Attempt status/Done/Remaining/Decisions/Next steps/Pitfalls/Previous verification failure/Evidence refs/Checkpoint); null → empty string.
- `MissionRuntime.buildHandoffForTask(taskId,{missionId})`: takes the task's **most recent** attempt to generate the brief; returns null if there is no attempt; the query is read-only and does not change state.
- **MissionDriver integration**: reads the handoff **before** `claimTask` (to avoid picking up a freshly created empty attempt), and passes `handoff` as input to the worker via `worker.run({missionId,task,attempt,handoff,runtime,effects})`. On first execution handoff is null; retries after verification failure receive the previous attempt's failure/done/remaining/decisions/checkpoint/evidence refs, without replaying the full old conversation.
- Handoff is data/hints for the next worker; the source of truth remains the Mission JSONL events and the artifact store.

## 4. Evidence

- `tests/handoff-artifacts.test.js` (4/4):
  1. ArtifactStore deduplication, persistence reload, sha256 verification, tamper detection;
  2. MissionRuntime rejects cheating checkpoints and unknown evidence hashes when a store is configured, and does not change state on rejection; mission completes after real artifacts pass;
  3. MissionDriver retry worker receives structured handoff (fromAttemptId/epoch/failure/done/remaining/decisions/nextSteps/pitfalls/output/checkpoint/evidenceRefs), and the task eventually completes;
  4. formatHandoff deterministic rendering and null handling.
- `evals/suites/m2-handoff-artifacts.mjs` → `evals/reports/m2-handoff-artifacts.{json,md}` (4/4).
- Full repository tests **64/64** (original 60 + 4 from this ADR); other eval suites remain passing.

## 5. Explicitly Not Implemented / Follow-up

- **Real git verification of workspaceCommit**: currently only saves/displays the workspaceCommit string, without verifying that the git object exists or the workspace state; artifactRefs and sessionSeq only get the verification described above.
- **Real DSH/ACP/CLI worker/evaluator adapters** are still not integrated; currently in-process adapters are used.
- Automatic tool call → EffectLedger interception, independent evaluation sub-account budget protection, automatic background scheduling, parallel DAG, merge queue, container isolation, and HITL are not implemented.
- Artifact store retention/capacity quota/encryption/compression/GC are not implemented; handoff is currently derived from worker-provided fields + evaluations, and does not automatically generate natural-language suggestions.
