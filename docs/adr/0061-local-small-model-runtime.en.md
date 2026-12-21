> [中文](0061-local-small-model-runtime.md) | English

# ADR-0061: Local Small Model Runtime Adaptation + Real CPU Inference (M3 Local Model)

- Status: Accepted; Date: 2026-12-20; Milestone: M3 `0.3.0-alpha.0`

## Implementation

- `src/mission/local-model.js`: `LlamaCliModelAdapter`
  - Default runtime directory is `<runtime-dir>/local-model` (can be overridden via `CAIRNLINE_LOCAL_MODEL_DIR`/options);
  - `status()`: checks `llama/llama-cli.exe` + `stories260K.gguf`; if missing, returns `LOCAL_MODEL_UNAVAILABLE` blocked;
  - `chat(messages,{maxTokens,temp,seed,timeoutMs})`: asynchronously wraps `spawnSync` to invoke the llama.cpp b13547 CPU binary with `--log-disable --no-display-prompt --single-turn`, parses the generated text between `> prompt` and `[ Prompt:`; timeout yields `LOCAL_MODEL_TIMEOUT`, failure yields `LOCAL_MODEL_FAILED`, empty output yields `LOCAL_MODEL_EMPTY`; `spawnImpl` is injectable for unit tests.
  - Exports `LlamaCliModelAdapter`, `LOCAL_MODEL_BLOCKED_CODE`.
- `scripts/provision-local-model.mjs`: downloads llama.cpp b13547 Win CPU zip (fixed SHA-256 `7329563060509840fcfcb8ff527b4f2e446464c8cdc309c338343000444ec77a`) and TinyStories-260K GGUF (`270cba1bd5109f42d03350f60406024560464db173c0e387d91f0426d3bd256d`), extracts to the runtime directory and writes a manifest; assets are not committed to git.
- `scripts/m3-local-model-smoke.mjs`: real inference of `Once upon a time` for 24 tokens, output `"Here?" Asked Jack.\nThey ran arou`, two greedy runs are consistent, **PASS 5/5 checks**: localRuntimeAvailable, realInferenceProducedText, deterministicGreedyOutput, modelAndRuntimeReported, noApiKeyRequired; reports `evals/reports/m3-local-model.{json,md}`; unit tests `tests/local-model.test.js` 3/3.

## Scope

- TinyStories-260K is a real, runnable small GGUF model used for offline inference smoke; it is not an instruction-following assistant model and cannot replace a real task-planning/conflict-repair LLM.
- No real external API was called (no API key configured); the OpenAI-compatible path of `ModelRouter`/`HttpModelAdapter` already has local HTTP tests.
- Runtime assets are downloaded by provisioning into the current verification environment's runtime directory and are not committed to git; release packaging/clean-machine acceptance remains to be done.
- Still incomplete: conflict mission real driver completion write-back + HITL automatic notification, generic task board/ledger cross-process instance lock/lease, installation acceptance from release zip on another clean machine, M3 restart comprehensive acceptance, `0.3.0-beta` release.
