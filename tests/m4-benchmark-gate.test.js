// SPDX-License-Identifier: MIT
// ADR-0082: m4 benchmark gate cost/tokensOut ratio thresholds, backward compatibility and CLI.
import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluateBenchmarkGate, cli, BASELINE_SCHEMA, DEFAULT_THRESHOLDS, readAliasMetric } from '../scripts/m4-benchmark-gate.mjs'
const clone = (x) => JSON.parse(JSON.stringify(x))

function baseCategories() {
  return [
    { id: 'code-repair', status: 'no-gap', cairnline: { runs: 3, passed: 3, taskSuccessRate: 1, falseCompletionRate: 0, meanDurationMs: 1000, totalTokensIn: 100, totalTokensOut: 500, totalCostMicros: 1000 } },
    { id: 'cross-session-memory', status: 'gap', cairnline: { runs: 3, passed: 3, taskSuccessRate: 1, falseCompletionRate: 0, meanDurationMs: 2000, totalTokensIn: 200, totalTokensOut: 800, totalCostMicros: 2000 } },
    { id: 'parallel-conflict', status: 'cairnline-only', cairnline: { pass: true } },
    { id: 'restart-resume', status: 'cairnline-only', cairnline: { deterministicPass: true, realHostKillPass: true } },
    { id: 'long-context/compaction', status: 'context-efficiency-evidence', cairnline: { schemaTokens: 5456, skillCatalogReductionPct: 65.6 } },
    { id: 'security-policy', status: 'cairnline-only', cairnline: { summary: { passed: 4, failed: 0 } } },
    { id: 'memory-embedding', status: 'capability-evidence', cairnline: { pass: true } },
  ]
}
function makeBaseline(overrides = {}) { return { schemaVersion: BASELINE_SCHEMA, commit: 'test', minRuns: 3, thresholds: {}, categories: baseCategories(), ...overrides } }
function run({ baseline = makeBaseline(), current = { categories: baseCategories() }, ...rest } = {}) { return evaluateBenchmarkGate({ baseline, current, ...rest }) }
const real = (res, id) => res.checked.find((c) => c.category === id && c.kind === 'real-AB')

test('gate passes unchanged metrics and records costRatio/tokensOutRatio', () => {
  const res = run()
  assert.equal(res.pass, true); assert.equal(res.status, 'PASS'); assert.deepEqual(res.errors, []); assert.deepEqual(res.regressions, [])
  for (const id of ['code-repair', 'cross-session-memory']) { const c = real(res, id); assert.ok(c, `missing checked real-AB ${id}`); assert.equal(c.costRatio, 1); assert.equal(c.tokensOutRatio, 1); assert.equal(c.ok, true) }
  assert.equal(DEFAULT_THRESHOLDS.maxCostRatio, 1.5); assert.equal(DEFAULT_THRESHOLDS.maxTokensOutRatio, 1.5); assert.equal(res.thresholds.maxCostRatio, 1.5)
})

test('gate flags a cost ratio above maxCostRatio as regression', () => {
  const cur = { categories: baseCategories() }; cur.categories[0].cairnline.totalCostMicros = 1600 // 1.6x
  const res = run({ current: cur })
  assert.equal(res.pass, false); assert.equal(res.status, 'FAIL')
  const reg = res.regressions.find((r) => r.category === 'code-repair' && r.metric === 'costRatio')
  assert.ok(reg, 'expected costRatio regression'); assert.equal(reg.ratio, 1.6); assert.equal(reg.baseline, 1000 / 3); assert.equal(reg.current, 1600 / 3); assert.equal(reg.baselineTotal, 1000); assert.equal(reg.currentTotal, 1600)
  const c = real(res, 'code-repair'); assert.equal(c.costRatio, 1.6); assert.equal(c.tokensOutRatio, 1); assert.equal(c.ok, false)
})

test('gate flags a tokensOut ratio above maxTokensOutRatio as regression', () => {
  const cur = { categories: baseCategories() }; cur.categories[1].cairnline.totalTokensOut = 1600 // 2.0x of 800
  const res = run({ current: cur })
  assert.equal(res.pass, false)
  const reg = res.regressions.find((r) => r.category === 'cross-session-memory' && r.metric === 'tokensOutRatio')
  assert.ok(reg, 'expected tokensOutRatio regression'); assert.equal(reg.ratio, 2)
  const c = real(res, 'cross-session-memory'); assert.equal(c.tokensOutRatio, 2); assert.equal(c.costRatio, 1); assert.equal(c.ok, false)
})

test('ratios under or equal to thresholds pass', () => {
  const cur = { categories: baseCategories() }; cur.categories[0].cairnline.totalCostMicros = 1500; cur.categories[0].cairnline.totalTokensOut = 750
  const res = run({ current: cur })
  assert.equal(res.pass, true); assert.equal(real(res, 'code-repair').costRatio, 1.5); assert.equal(real(res, 'code-repair').tokensOutRatio, 1.5)
})

test('baseline.thresholds override maxCostRatio and maxTokensOutRatio', () => {
  const cur = { categories: baseCategories() }; cur.categories[0].cairnline.totalCostMicros = 1600; cur.categories[0].cairnline.totalTokensOut = 800
  const strict = run({ baseline: makeBaseline({ thresholds: { maxCostRatio: 2, maxTokensOutRatio: 2 } }), current: cur })
  assert.equal(strict.pass, true); assert.equal(strict.thresholds.maxCostRatio, 2); assert.equal(strict.thresholds.maxTokensOutRatio, 2)
  const tight = run({ baseline: makeBaseline({ thresholds: { maxCostRatio: 1.2, maxTokensOutRatio: 1.2 } }), current: cur })
  assert.equal(tight.pass, false); assert.deepEqual(tight.regressions.map((r) => r.metric).sort(), ['costRatio', 'tokensOutRatio'])
})

test('missing cost/tokensOut fields stay backward compatible (skipped, not failed)', () => {
  const cur = { categories: baseCategories() }
  delete cur.categories[0].cairnline.totalCostMicros; delete cur.categories[0].cairnline.totalTokensOut
  const base = makeBaseline(); delete base.categories[0].cairnline.totalCostMicros; delete base.categories[0].cairnline.totalTokensOut
  cur.categories[1].cairnline.totalCostMicros = null // null is treated as absent
  const res = run({ baseline: base, current: cur })
  assert.equal(res.pass, true)
  const c0 = real(res, 'code-repair'); assert.equal(c0.costRatio, null); assert.equal(c0.tokensOutRatio, null); assert.equal(c0.ok, true)
  const c1 = real(res, 'cross-session-memory'); assert.equal(c1.costRatio, null); assert.equal(c1.tokensOutRatio, 1)
})

test('alias fields costMicros/tokensOut are accepted when totals are absent', () => {
  const cur = { categories: baseCategories() }; delete cur.categories[0].cairnline.totalCostMicros; delete cur.categories[0].cairnline.totalTokensOut; cur.categories[0].cairnline.costMicros = 1400; cur.categories[0].cairnline.tokensOut = 700
  const base = makeBaseline(); delete base.categories[0].cairnline.totalCostMicros; delete base.categories[0].cairnline.totalTokensOut; base.categories[0].cairnline.costMicros = 1000; base.categories[0].cairnline.tokensOut = 500
  const res = run({ baseline: base, current: cur })
  assert.equal(res.pass, true); const c = real(res, 'code-repair'); assert.equal(c.costRatio, 1.4); assert.equal(c.tokensOutRatio, 1.4); assert.equal(c.costMicros, 1400); assert.equal(c.baselineCostMicros, 1000)
  assert.deepEqual(readAliasMetric({ costMicros: 5 }, ['totalCostMicros', 'costMicros']), { state: 'ok', key: 'costMicros', value: 5 })
})

test('present but non-numeric cost/tokensOut fields are errors (fail closed)', () => {
  const cur = { categories: baseCategories() }; cur.categories[0].cairnline.totalCostMicros = '1000'
  const res = run({ current: cur })
  assert.equal(res.pass, false); assert.ok(res.errors.some((e) => /code-repair: current cost field totalCostMicros must be numeric/.test(e)), res.errors.join('; '))
  assert.equal(real(res, 'code-repair').ok, false)
  const cur2 = { categories: baseCategories() }; cur2.categories[1].cairnline.totalTokensOut = 'many'
  const res2 = run({ current: cur2 })
  assert.equal(res2.pass, false); assert.ok(res2.errors.some((e) => /cross-session-memory: current tokensOut field totalTokensOut must be numeric/.test(e)))
  const base = makeBaseline(); base.categories[0].cairnline.totalCostMicros = 'oops'
  const res3 = run({ baseline: base })
  assert.equal(res3.pass, false); assert.ok(res3.errors.some((e) => /code-repair: baseline cost field totalCostMicros must be numeric/.test(e)))
})

test('deterministic category upgraded to real-AB compares against capability-only baseline via absolute thresholds', () => {
  const cur = { categories: baseCategories() }
  cur.categories[2] = { id: 'parallel-conflict', status: 'no-gap', cairnline: { pass: true, deterministicPass: true, runs: 3, passed: 3, taskSuccessRate: 1, falseCompletionRate: 0, meanDurationMs: 500, totalTokensOut: 100, totalCostMicros: 300 } }
  const ok = run({ current: cur })
  assert.equal(ok.pass, true, ok.errors.concat(ok.regressions.map((r) => r.message)).join('; '))
  const c = real(ok, 'parallel-conflict'); assert.ok(c); assert.equal(c.costRatio, null); assert.equal(c.tokensOutRatio, null); assert.equal(c.ok, true)
  assert.ok(ok.warnings.some((w) => /parallel-conflict: baseline has no real-AB metrics/.test(w)))
  const worse = clone(cur); worse.categories[2].cairnline.taskSuccessRate = 2 / 3; worse.categories[2].cairnline.falseCompletionRate = 1 / 3
  const bad = run({ current: worse })
  assert.equal(bad.pass, false); assert.ok(bad.regressions.some((r) => r.category === 'parallel-conflict' && r.metric === 'taskSuccessRate')); assert.ok(bad.regressions.some((r) => r.category === 'parallel-conflict' && r.metric === 'falseCompletionRate'))
})

test('missing required deterministic category still fails closed', () => {
  const cur = { categories: baseCategories().filter((c) => c.id !== 'security-policy') }
  const res = run({ current: cur })
  assert.equal(res.pass, false); assert.ok(res.errors.some((e) => /missing required deterministic category: security-policy/.test(e)))
})

test('CLI against the frozen baseline and stage2 summary still PASSes', () => {
  // Same CLI code path as `node scripts/m4-benchmark-gate.mjs ...`, invoked in-process
  // so it also runs where a sandbox blocks child processes.
  const lines = []
  const code = cli(['--baseline', 'evals/baselines/m4-baseline.json', '--current', 'evals/benchmarks/m4/stage2-summary.json'], { log: (...a) => lines.push(a.join(' ')) })
  assert.equal(code, 0, lines.join('\n')); const out = JSON.parse(lines.join('\n')); assert.equal(out.status, 'PASS'); assert.equal(out.pass, true); assert.deepEqual(out.errors, []); assert.deepEqual(out.regressions, [])
  const realChecked = out.checked.filter((c) => c.kind === 'real-AB'); assert.ok(realChecked.length >= 2); assert.ok(realChecked.every((c) => 'costRatio' in c && 'tokensOutRatio' in c))
})

test('cost/tokensOut ratios are normalized per run when current and baseline have different run counts', () => {
  // Baseline: 3 runs, total cost 1000, tokensOut 500. Current: 6 runs with the SAME per-run cost/tokens.
  const cur = { categories: baseCategories() }; cur.categories[0].cairnline.runs = 6; cur.categories[0].cairnline.totalCostMicros = 2000; cur.categories[0].cairnline.totalTokensOut = 1000
  const res = run({ current: cur })
  assert.equal(res.pass, true, JSON.stringify(res.regressions))
  const c = real(res, 'code-repair'); assert.equal(c.costRatio, 1); assert.equal(c.tokensOutRatio, 1); assert.equal(c.costPerRunCurrent, 2000 / 6); assert.equal(c.tokensOutPerRunBaseline, 500 / 3)
  // A real per-run regression is still caught: 6 runs, per-run cost 1.6x and tokensOut 2x the baseline.
  const worse = { categories: baseCategories() }; worse.categories[0].cairnline.runs = 6; worse.categories[0].cairnline.totalCostMicros = 3200; worse.categories[0].cairnline.totalTokensOut = 2000
  const res2 = run({ current: worse })
  assert.equal(res2.pass, false)
  assert.equal(res2.regressions.filter((r) => r.category === 'code-repair').length, 2)
  const costReg = res2.regressions.find((r) => r.category === 'code-repair' && r.metric === 'costRatio'); assert.equal(costReg.ratio, 1.6); assert.equal(costReg.currentRuns, 6); assert.equal(costReg.baselineRuns, 3)
})
