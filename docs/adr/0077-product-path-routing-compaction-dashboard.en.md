# ADR-0077: Wire TieredModelRouter, container status, compaction and dashboard into product tool paths

Status: Accepted; Date: 2026-12-21; Milestone: M4 `0.4.0-alpha.0`

> English | [中文](0077-product-path-routing-compaction-dashboard.md)

## Changes

- The `llm/stream` product hook now uses `selectDshModelTier`:
  - New `config.modelRouting` (enabled by default, provider `deepseek-official`, defaultTier `standard`, allowDegradation `true`, threshold `0.85`, strong/standard/cheap tiers);
  - Rewrites `options.provider/model` only when the request provider matches the configured provider; applies before budget reservation, estimation and settlement;
  - Uses `ledger.status(accountId).pressure`; when pressure crosses the threshold, degrades strong → standard (toward cheaper tiers); throws `MODEL_DEGRADATION_REQUIRED` when degradation is explicitly disabled.
- New tools (added to `DEFAULT_CORE_TOOLS`, `CAIRNLINE_OWN_TOOLS`, and the tool-effect interceptor allowlist so progressive disclosure does not deny them):
  - `cairnline_compact`: calls `buildMissionCompaction` and returns the deterministic structured compaction digest (goal/state/completed/pending/facts/evidence/verbatim tail);
  - `cairnline_dashboard`: returns live JSON from `buildDashboardState` (missions/tasks/attempts/evaluations/accounts/escalations);
  - `cairnline_isolation`: returns the active isolation policy/status (mode/runtimeDir/blocked/blockedReason/worktreeFallbackAllowed/status/bundleOk).
- Default container isolation remains driven by `mission.isolation` defaulting to `container/qemu`; status and factory are exposed through `ctx.cairnlineIsolation` and the `cairnline_isolation` tool, with explicit blocked status when the runtime is missing/invalid.

## Evidence

- `tests/product-wiring.test.js` 3/3:
  1. `selectDshModelTier` tier selection, budget-pressure degradation, no-degradation `MODEL_DEGRADATION_REQUIRED`, empty config returns null;
  2. after apply, `llm/stream` rewrites provider/model: first request uses strong, second degrades to standard when ledger pressure reaches the threshold;
  3. `cairnline_compact` returns `[Structured compaction]` including mission goal; `cairnline_dashboard` returns JSON including the mission; `cairnline_isolation` returns container mode/blocked/status.
- `tests/plugin.test.js` + `tests/evaluator-isolation.test.js` 18/18 (tool exposure/isolation not regressed).

## Note

- `cairnline_compact` exposes the structured digest as a tool; native replacement of the DSH CompactionEngine and a DSH Web client slot remain deeper native seam integrations. Current product paths consume the digest and dashboard through tools and the local dashboard service.
