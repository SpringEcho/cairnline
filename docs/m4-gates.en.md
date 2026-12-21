> [中文](m4-gates.md) | English

# M4 Progress and Acceptance (`1.0.0` Target)

- Start date: 2026-12-20; current development version: `0.4.0-alpha.0`
- M3 status: `0.3.0-beta` has been closed out; same-machine clean-room offline installation acceptance passed, installation verification on an independent physical machine is still pending. Real DeepSeek chat and Alibaba Cloud Bailian embedding smoke tests passed; merging of 3 external contributors has not yet been achieved.
- M4 `1.0.0` has not yet met all exit criteria; this page lists completed items and remaining items.

## DESIGN §14 M4 Key Deliverables

Memory seam and local implementation + memcore bridge, evaluation regression gate, failure→proposal pipeline, tiered model routing and degradation, complete policy pages and documentation.

Exit criteria: all target metrics have baseline comparisons; documentation, contribution guide, compatibility matrix, and security advisory process are ready; at least 3 external contributors merged (not yet achieved).

## Completed (all with commit and test/acceptance evidence)

| Slice | Content | Evidence |
|---|---|---|
| ADR-0068 Memory Service | `remember/recall/forget/consolidate/review/export/status`; scope/kind/refs/source/confidence/importance/topic/TTL; secret scan rejection with audit containing no content; exact/near-neighbor deduplication; topic conflicts coexist; global pending_review; hybrid recall vector+lexical+importance+recency; persistent records/audit | `tests/memory-service.test.js` 6/6 |
| ADR-0069 Failure→Proposal | `ProposalPipeline`: failure classification → pending_review draft (eval-case/skill-draft/policy-rule/context-adjustment), evidence+targetVersion; manual accept/reject; accepted still `applied:false`, does not automatically modify policies/skills | `tests/proposal-pipeline.test.js` 3/3 |
| ADR-0070 Regression Gate | `evaluateRegressionGate`/`assertRegressionGate`: success rate/recovery rate/false completion/cost/error/retry/latency/token/human intervention thresholds; missing metrics skipped; no comparable metrics or insufficient samples fail-closed; `EVAL_REGRESSION_GATE_FAILED` | `tests/regression-gate.test.js` 3/3 |
| ADR-0071 Tiered Model Routing/Degradation | `TieredModelRouter` strong/standard/cheap; unavailable or budget.pressure>=threshold degrades and records tried; allowDegradation:false throws `MODEL_DEGRADATION_REQUIRED`; hardExceeded throws `MODEL_BUDGET_BLOCKED`; all unavailable `MODEL_UNAVAILABLE` | `tests/model-tiers.test.js` 3/3 |
| ADR-0072 memcore Export Bridge + driver failure hook | `MemcoreBridge.exportReadOnly` approved JSONL, pending excluded, secondary sensitive scan, does not write memcore DB; `MissionDriver({proposalPipeline})` automatically captures worker/evaluator error and verdict fail as pending_review proposals | memory tests 6/6; `tests/driver-proposal-hook.test.js` 2/2 |
| ADR-0073 Default Local Neural Embedding | **multilingual-e5-small (MIT) INT8 ONNX, 384 dimensions**; onnxruntime-node 1.31.1 + @huggingface/tokenizers 0.2.0; e5 query:/passage: prefixes, masked mean pool + L2; missing blocked; default `memory.embedding.provider=neural-local`; SHA-256 provisioning | Real CPU smoke PASS 6/6: Chinese query relevant 0.8516 vs irrelevant 0.7352, MemoryService top hit; `tests/neural-embedding.test.js` 3/3; report `evals/reports/m4-neural-embedding.*` |
| ADR-0074 Real External Provider | DeepSeek chat (`https://api.deepseek.com`, reply pong, usage 14, 755ms) + Alibaba Cloud Bailian `text-embedding-v3` (1024 dimensions, 283ms); credentials via environment variables only, not persisted/printed | `scripts/m4-external-provider-smoke.mjs` PASS 2/2; report `evals/reports/m4-external-provider.*` |
| ADR-0075 SQLite FTS5 Memory Index | `SqliteMemoryIndex` node:sqlite WAL + FTS5; transactional sync/BM25/scope/reopen; MemoryService saves and syncs FTS, recall adds fts component; plugin creates `<dataDir>/memory/memory.sqlite` | `tests/sqlite-memory-index.test.js` 2/2 |
| ADR-0076 Tools + memcore Reverse Query + Regression CLI/CI | `cairnline_memory`, `cairnline_proposals` tools (listed in Cairnline own tools to avoid progressive disclosure false deny); `MemcoreBridge.recall` read-only call to external memcore CLI (requires `MEMCORE_CLI`, explicit error if unconfigured/failed, does not modify memcore); `scripts/regression-gate.mjs` + CI baseline self-check; partial baseline `evals/baselines/m4-baseline.json` | Targeted tests total 14/14; CI full pass |

## Remaining Items

- **Complete M4 target metric baseline comparison**: `evals/baselines/m4-baseline.json` contains only partial baselines (samples=1, taskSuccessRate=1, falseCompletionRate=0, crashRecoveryRate=1, etc. from deterministic acceptance), `unmeasured` still includes costPerTask/meanRetries/p95LatencyMs/meanPromptTokens/meanHumanInterventions as well as full vanilla DSH vs Cairnline A/B; regression gate CI currently only does baseline self-check, not connected to real full metric reports.
- **Review UI**: memory/proposals already have tools/API, but no standalone panel UI; accepted proposal only records `applied:false`, with no process to automatically generate PR / eval suite / skill versioned files.
- **sqlite-vec disk vector table**: vectors are currently still recomputed from content (in-memory cache), FTS5 is persisted to SQLite; DESIGN's "vector index sqlite-vec or equivalent local solution" is currently a hybrid of JSON store + in-memory vectors + SQLite FTS5, not a sqlite-vec persistent vector index.
- **Complete policy pages/compatibility matrix/security advisory process closure**: policy implementation, `docs/compatibility.md`, and `SECURITY.md` already exist; complete policy page review and security advisory publication process still need to be completed.
- **3 external contributors merged**: community governance goal for M4 `1.0.0`, currently no external contributor PRs merged.
- **All M4 real provider cost/latency/retry/human intervention data baselines**: not yet measured.

## Current Conclusion

M4 has landed Memory, neural embedding, FTS5, failure→proposal, regression gate, tiered routing, memcore bridge, tools, and real external provider smoke tests; before `1.0.0` release, full metric baselines, review UI and accepted proposal process, complete policy/security process documentation, and external contributor merges still need to be completed. Current version is `0.4.0-alpha.0`.
