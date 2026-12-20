// SPDX-License-Identifier: MIT
// ADR-0070: M4 eval regression gate tests.
import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluateRegressionGate, assertRegressionGate, DEFAULT_REGRESSION_THRESHOLDS } from '../src/eval/regression-gate.js'

test('regression gate passes unchanged metrics and flags success/cost regressions', () => {
  const baseline = { samples: 20, taskSuccessRate: 0.8, falseCompletionRate: 0.1, costPerTask: 100, meanToolErrors: 1, crashRecoveryRate: 0.9 }; const same = evaluateRegressionGate({ baseline, current: { ...baseline } }); assert.equal(same.pass, true); assert.equal(same.regressions.length, 0); assert.ok(same.checked.length >= 5)
  const worse = evaluateRegressionGate({ baseline, current: { ...baseline, taskSuccessRate: 0.7, falseCompletionRate: 0.15, costPerTask: 140 } }); assert.equal(worse.pass, false); assert.deepEqual(worse.regressions.map((r) => r.metric).sort(), ['costPerTask', 'falseCompletionRate', 'taskSuccessRate']); assert.throws(() => assertRegressionGate({ baseline, current: { ...baseline, taskSuccessRate: 0.7 } }), (e) => e.code === 'EVAL_REGRESSION_GATE_FAILED')
  const tolerance = evaluateRegressionGate({ baseline, current: { ...baseline, taskSuccessRate: 0.77, costPerTask: 115 } }); assert.equal(tolerance.pass, true)
})

test('gate flags recovery drops and latency/token regressions; custom thresholds honored', () => {
  const baseline = { taskSuccessRate: 0.9, crashRecoveryRate: 0.9, p95LatencyMs: 1000, meanPromptTokens: 500 }; const r = evaluateRegressionGate({ baseline, current: { ...baseline, crashRecoveryRate: 0.8, p95LatencyMs: 1500, meanPromptTokens: 700 } }); assert.equal(r.pass, false); assert.deepEqual(r.regressions.map((x) => x.metric).sort(), ['crashRecoveryRate', 'meanPromptTokens', 'p95LatencyMs'])
  const custom = evaluateRegressionGate({ baseline, current: { ...baseline, meanPromptTokens: 700 }, thresholds: { meanPromptTokens: 0.5 } }); assert.equal(custom.pass, true); assert.equal(DEFAULT_REGRESSION_THRESHOLDS.costPerTask, 0.2)
})

test('insufficient samples or no comparable metrics fails closed with explicit diagnostics', () => {
  const low = evaluateRegressionGate({ baseline: { samples: 5, taskSuccessRate: 0.9 }, current: { samples: 5, taskSuccessRate: 0.9 }, minSamples: 20 }); assert.equal(low.pass, false); assert.equal(low.insufficientSamples, true); assert.ok(low.skipped.some((s) => s.metric === 'samples'))
  const none = evaluateRegressionGate({ baseline: {}, current: {} }); assert.equal(none.pass, false); assert.ok(none.skipped.some((s) => s.metric === '*')); assert.equal(none.checked.length, 0)
  const partial = evaluateRegressionGate({ baseline: { taskSuccessRate: 0.8, costPerTask: 100 }, current: { taskSuccessRate: 0.8 } }); assert.equal(partial.pass, true); assert.ok(partial.skipped.some((s) => s.metric === 'costPerTask'))
})
