# ADR-0081: Stage 3 — frozen benchmark baseline, regression gate and nightly real-provider benchmark

Status: Accepted; Date: 2026-12-21; Milestone: M4 `0.4.0-alpha.0`

> English | [中文](0081-benchmark-stage3-gate-baseline.md)

## Changes

- `scripts/m4-freeze-baseline.mjs`: freezes the formal `evals/baselines/m4-baseline.json` from `evals/benchmarks/m4/stage2-summary.json`; refuses to freeze unless all 7 categories exist; records schemaVersion `cairnline-benchmark-baseline-v1`, commit, DSH/Node, provider, thresholds (maxSuccessDrop 0.05 / maxFalseCompletionRise 0.02 / maxDurationRatio 1.5), minRuns 3, category snapshot, unmeasured and caveat; includes legacy `metrics` for the older regression-gate CLI self-check.
- `scripts/m4-benchmark-gate.mjs`: compares frozen baseline with current stage2 summary:
  - real A/B `code-repair`, `cross-session-memory`: enforce runs >= minRuns, taskSuccessRate, falseCompletionRate and meanDurationMs thresholds; success drop >0.05, false-completion rise >0.02 or duration ratio >1.5 fails;
  - deterministic capabilities `parallel-conflict`, `restart-resume`, `security-policy`, `long-context/compaction`, `memory-embedding` must pass; schemaTokens rise >10% is a regression;
  - missing categories, non-numeric metrics or provider-failed empty summary fail closed; `--deterministic-only` is used by normal CI; `--record-trend` appends to `evals/benchmarks/m4/trend.json`.
- `.github/workflows/ci.yml`: adds normal CI step `M4 benchmark gate (deterministic capability baseline)` without real API keys.
- `.github/workflows/m4-benchmark.yml`: `workflow_dispatch` + nightly cron; installs npm ci and pinned `@deepseek-ai/dsh@0.3.0-rc.2`, provisions embedding model, runs stage1/stage2 real DeepSeek benchmarks, aggregates stage2 report, gates against frozen baseline, uploads artifacts; requires repository secret `DEEPSEEK_API_KEY`.
- `m4-benchmark-report.mjs` pilot baseline now writes `evals/baselines/m4-baseline-pilot.json` and no longer overwrites formal `m4-baseline.json`.
- Initial `evals/benchmarks/m4/trend.json` records the first PASS snapshot.
- Current baseline: commit `e1dccf16def5c8727ce946c65ad1657b38e9d24c`, 7 categories, self-check PASS.

## Evidence

- `node scripts/m4-freeze-baseline.mjs` → frozen baseline 7 categories.
- `node scripts/m4-benchmark-gate.mjs --baseline evals/baselines/m4-baseline.json --current evals/benchmarks/m4/stage2-summary.json --record-trend evals/benchmarks/m4/trend.json` → PASS.
- `node scripts/regression-gate.mjs --baseline evals/baselines/m4-baseline.json --current evals/baselines/m4-baseline.json` → PASS.
- Normal CI runs deterministic-only gate; nightly workflow needs `DEEPSEEK_API_KEY` secret.
