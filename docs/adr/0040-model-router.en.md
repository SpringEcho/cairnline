> [中文](0040-model-router.md) | English

# ADR-0040: Local/External Model Routing Foundation (M3 Slice 9)

- Status: Accepted; Date: 2026-12-20; Milestone: M3 `0.3.0-alpha.0` in progress

## Implementation (`src/mission/model-router.js`)

- `ModelRouter({local?, external?, fallback='external', defaultRoute='auto', probe?})`: local/external each have `{enabled?, model?, baseUrl?, probe?}`.
- `status({refresh?})` caches probe status: configured/enabled/available/model/baseUrl; default probe: explicit `probe()` takes priority; when `baseUrl+command`, executes `--version`; endpoints with a baseUrl are considered configured and reachable (real HTTP health checks are done by the adapter); disabled/missing configuration is unavailable.
- `select({route='auto'|'local'|'external', refresh?})`: auto prefers local then external; an explicit route is tried first, then falls back according to `fallback` (local/external/none); returns `{ok:true, route, model, baseUrl, fallbackUsed, tried}`; if all are unavailable, throws a structured `MODEL_UNAVAILABLE` (blocked=true, tried, status), never pretending a route is available.
- Evidence: `tests/model-router.test.js` 3/3; `evals/suites/m3-model-router.mjs` 3/3 → `evals/reports/m3-model-router.{json,md}`; full repository tests 138/138.

## Not Implemented

- Actual embedding/runtime and inference calls for local small models, real external API requests/timeouts/retries/cost accounting, HTTP health checks/credential management;
- Self-contained container runtime/actual container execution/container adapter, conflict tasks/HITL, plugin auto supervisor timer/multi-instance lock, task board cross-process lock, full parallel repair end-to-end acceptance.
