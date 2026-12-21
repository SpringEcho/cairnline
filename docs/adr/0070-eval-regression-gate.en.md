> [中文](0070-eval-regression-gate.md) | English

# ADR-0070: M4 Evaluation Regression Gate (Baseline Comparison + Threshold fail-closed)

- Status: Accepted; Date: 2026-12-20; Milestone: M4 `0.4.0-alpha.0`

## Implementation `src/eval/regression-gate.js`

- `DEFAULT_REGRESSION_THRESHOLDS`: taskSuccessRate/crashRecoveryRate absolute decrease 0.05, falseCompletionRate absolute increase 0.02, costPerTask/meanToolErrors/meanRetries/p95LatencyMs/meanPromptTokens/meanHumanInterventions relative increase 20%, securityLeaks increase 0.
- `evaluateRegressionGate({baseline,current,thresholds?,minSamples?})`:
  - Metric direction: higher (taskSuccessRate, crashRecoveryRate), lower (the rest);
  - Ratios/cost/latency/tokens/errors/retries/human interventions are compared by relative change ratio=(current-baseline)/|baseline|; success rate/false completion/recovery rate/leak count are compared by absolute delta;
  - Thresholds can be overridden; missing or non-numeric metrics go into `skipped` instead of being treated as 0 and passing; with no comparable metrics at all, fail-closed (pass=false);
  - `minSamples`: if the baseline/current report's explicit samples/n is below the threshold, then insufficientSamples=true, pass=false;
  - Returns `{pass, insufficientSamples, regressions, skipped, checked}`, with each regression carrying metric/direction/baseline/current/delta/ratio/limit/message.
- `assertRegressionGate(args)`: on failure throws `EVAL_REGRESSION_GATE_FAILED` with `.result`, suitable for CI.
- Exports `evaluateRegressionGate`, `assertRegressionGate`, `DEFAULT_REGRESSION_THRESHOLDS`.
- Evidence: `tests/regression-gate.test.js` **3/3** (passes with no regression, detects regressions in success rate/false completion/cost/recovery rate/latency/tokens, custom thresholds, insufficient samples fail-closed, no comparable metrics fail-closed, missing metrics skipped).

## Still Not Completed

- The regression gate has not yet been wired into a real CI workflow / automatic eval report generation; a complete baseline comparison report (vanilla DSH vs Cairnline, all M4 metrics) has not yet been produced; for other M4 items see `docs/m4-gates.md`.
