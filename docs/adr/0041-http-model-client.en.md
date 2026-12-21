> [中文](0041-http-model-client.md) | English

# ADR-0041: HTTP Model Client (Local/External OpenAI-Compatible Routing, M3 Slice 10)

- Status: Accepted; Date: 2026-12-20; Milestone: M3 `0.3.0-alpha.0` in progress

## Implementation (`src/mission/model-client.js`, exported from `src/index.js`)

- `HttpModelAdapter({baseUrl, model, apiKey?, timeoutMs=15000, endpoint='/chat/completions', headers?, fetchImpl?})`; throws TypeError if baseUrl/model is missing; uses global fetch by default, fetchImpl can be injected.
- `chat(messages, {maxTokens?, temperature?, headers?, endpoint?, signal?})`:
  - POST `${baseUrl}${endpoint}`, JSON `{model, messages, max_tokens?, temperature?}`; if apiKey is configured, adds `Authorization: Bearer <key>` (not logged/not persisted);
  - 2xx JSON parses `choices[0].message.content` or `output_text`/`response`, returns `{content, usage, model, raw}`;
  - non-2xx → `MODEL_HTTP_ERROR` (status, response snippet); non-JSON/missing content → `MODEL_INVALID_RESPONSE`;
  - timeout or external signal abort → AbortController cancels request, throws `MODEL_TIMEOUT` (classification transient); timer is cleaned up after timeout.
- Can serve as the invocation layer for local models (Ollama/vLLM/LM Studio and other OpenAI-compatible endpoints) or external APIs; used together with ModelRouter.

## Evidence

- `tests/model-client.test.js` 4/4: successful request verifies path/auth/body/params and content/usage/model parsing; 502→MODEL_HTTP_ERROR(status=502) and missing content→MODEL_INVALID_RESPONSE; 1000ms slow service aborted at 60ms timeout as transient MODEL_TIMEOUT; constructor validation and injected fetchImpl/output_text.
- `evals/suites/m3-model-client.mjs` → `evals/reports/m3-model-client.{json,md}` 4/4; full repository tests 142/142.

## Not Implemented

- Actual bundling of local small models with the package/runtime/process management (currently only invoked via HTTP endpoints); streaming responses/tool calls/multimodality/retry backoff/cost and budget accounting/HTTP health checks/credential storage; self-contained container backend/actual container execution/adapter, conflict tasks/HITL, plugin auto supervisor timer/multi-instance lock, task board cross-process lock, full parallel repair end-to-end acceptance.
