> [中文](0076-memory-tools-memcore-query-regression-cli.md) | English

# ADR-0076: M4 Tool Registration, memcore Reverse Query, and Regression Gate CI Integration

- Status: Accepted; Date: 2026-12-21; Milestone: M4 `0.4.0-alpha.0`

## Implementation

### 1. `cairnline_memory` / `cairnline_proposals` tools (`src/index.js`)

- `cairnline_memory` (host independent):
  - actions: remember / recall / forget / consolidate / review / status;
  - remember supports scope/kind/content/summary/refs/source/topic/importance/approved; still goes through MemoryService sensitive rejection, deduplication, conflict, global pending_review;
  - recall returns id/scope/content/source/refs/score;
  - forget/consolidate retain audit without content; review handles global pending; status returns counts.
- `cairnline_proposals`:
  - actions: record / list / get / review / status;
  - record generates a pending_review proposal (applied=false); review is manual accept/reject only; it will not be applied automatically.
- Registered in the `ctx.tools.register` list; `toolDefinitions` deps pass in `memory, proposals`.

### 2. MemcoreBridge read-only reverse query

- `MemcoreBridge.recall(query,{k=5,cliPath=process.env.MEMCORE_CLI,execImpl=spawnSync,timeoutMs=15000})`:
  - If `MEMCORE_CLI` is not configured, returns `{ok:false,code:'MEMCORE_UNAVAILABLE'}`, without pretending to be available;
  - When configured, calls the external memcore CLI `search <query> --k <k>` (read-only); on success returns `{ok:true,query,k,output,readOnly:true}`; on failure `MEMCORE_QUERY_FAILED`;
  - **Does not modify the memcore repository/data**; the memcore GitHub sync mentioned to the user applies only when memcore needs to be changed; this bridge does not touch memcore code.
- Evidence: `tests/memory-service.test.js` is now 6/6 (added recall unconfigured/success/failure paths; read-only).

### 3. Regression gate CLI + CI integration + partial baseline

- `scripts/regression-gate.mjs --baseline <json> --current <json> [--thresholds <json|file>] [--min-samples N]`:
  - Reads `{metrics:{...}}` or flat JSON; calls `evaluateRegressionGate`; prints result JSON; exits 1 on failure; exits 2 on missing arguments.
- `.github/workflows/ci.yml` adds a step: `Regression gate smoke (baseline self-check)` runs `node scripts/regression-gate.mjs --baseline evals/baselines/m4-baseline.json --current evals/baselines/m4-baseline.json` (ensuring the CLI/workflow actually executes on both platforms).
- `evals/baselines/m4-baseline.json`: **partial baseline** (aggregated from M3 real QEMU parallel fix 4/4, restart 10/10, clean-room 6/6: samples=1, taskSuccessRate=1, falseCompletionRate=0, crashRecoveryRate=1, meanToolErrors=0, securityLeaks=0); `unmeasured` explicitly lists costPerTask/meanRetries/p95LatencyMs/meanPromptTokens/meanHumanInterventions and the full vanilla DSH vs Cairnline A/B as not yet measured. This baseline is not a claim that "all M4 metrics already have baseline comparisons."

## Evidence

- Tests: memory-service 6/6, neural-embedding 3/3, sqlite-memory-index 2/2, regression-gate 3/3, totaling 14/14 passed; `scripts/regression-gate.mjs` baseline self-check passed; `scripts/check.mjs` passed; plugin hot reload verified successfully.
- Still incomplete: full M4 all-metrics baseline (real provider cost/latency/retries/human interventions/vanilla A/B), review UI (currently only tools/API), accepted proposal → PR/eval suite/skill versioned auto-merge flow, full policy/compatibility matrix/security advisory documentation, 3 external contributors not yet achieved.
