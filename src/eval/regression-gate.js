// SPDX-License-Identifier: MIT
// M4 eval regression gate (ADR-0070): compare a current eval report against a
// baseline report using explicit thresholds. Deterministic, pure, CI-friendly;
// missing metrics are reported as skipped, not silently treated as passing.
const DIRECTIONS = {
  taskSuccessRate: 'higher', crashRecoveryRate: 'higher', falseCompletionRate: 'lower', costPerTask: 'lower',
  meanToolErrors: 'lower', meanRetries: 'lower', securityLeaks: 'lower', p95LatencyMs: 'lower',
  meanPromptTokens: 'lower', meanHumanInterventions: 'lower',
}
export const DEFAULT_REGRESSION_THRESHOLDS = { taskSuccessRate: 0.05, crashRecoveryRate: 0.05, falseCompletionRate: 0.02, costPerTask: 0.2, meanToolErrors: 0.2, meanRetries: 0.2, securityLeaks: 0, p95LatencyMs: 0.2, meanPromptTokens: 0.2, meanHumanInterventions: 0.2 }
const RELATIVE_METRICS = new Set(['costPerTask', 'meanToolErrors', 'meanRetries', 'p95LatencyMs', 'meanPromptTokens', 'meanHumanInterventions'])
export function evaluateRegressionGate({ baseline = {}, current = {}, thresholds = {}, minSamples = null } = {}) {
  const limits = { ...DEFAULT_REGRESSION_THRESHOLDS, ...(thresholds ?? {}) }; const regressions = []; const skipped = []; const checked = []
  if (minSamples !== null) { for (const [label, r] of [['baseline', baseline], ['current', current]]) { const n = r?.samples ?? r?.n ?? null; if (n !== null && n < minSamples) { skipped.push({ metric: 'samples', report: label, reason: `samples ${n} < minSamples ${minSamples}` }); return { pass: false, insufficientSamples: true, regressions, skipped, checked } } } }
  for (const [metric, direction] of Object.entries(DIRECTIONS)) {
    const b = baseline?.[metric]; const c = current?.[metric]; if (!Number.isFinite(b) || !Number.isFinite(c)) { if (b !== undefined || c !== undefined) skipped.push({ metric, reason: 'metric missing or non-numeric' }); continue }
    const delta = c - b; const limit = limits[metric]; if (!Number.isFinite(limit)) { skipped.push({ metric, reason: 'no threshold' }); continue }
    const relative = RELATIVE_METRICS.has(metric) && direction === 'lower'; const ratio = relative ? (c - b) / Math.max(Math.abs(b), 1e-9) : null
    const bad = direction === 'higher' ? delta < -limit : relative ? ratio > limit : delta > limit; checked.push({ metric, direction, baseline: b, current: c, delta, ratio, limit, pass: !bad })
    if (bad) regressions.push({ metric, direction, baseline: b, current: c, delta, ratio, limit, message: `${metric} regressed by ${relative ? `ratio ${ratio.toFixed(3)}` : `delta ${delta}`} beyond ${limit}` })
  }
  if (checked.length === 0) skipped.push({ metric: '*', reason: 'no comparable metrics' })
  return { pass: regressions.length === 0 && checked.length > 0, insufficientSamples: false, regressions, skipped, checked }
}
export function assertRegressionGate(args) { const result = evaluateRegressionGate(args); if (!result.pass) { const e = new Error(`eval regression gate failed: ${result.regressions.map((r) => r.message).join('; ') || 'no comparable metrics'}`); e.code = 'EVAL_REGRESSION_GATE_FAILED'; e.result = result; throw e } return result }
