#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// M4 stage-3 benchmark regression gate (ADR-0081): compares a frozen benchmark
// baseline with a current stage-2 summary. Fail-closed on missing categories,
// missing samples, non-numeric metrics or capability regression. Can append a
// trend snapshot. CI runs deterministic/mock gates; nightly/manual uses real provider.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'); const args = process.argv.slice(2); const arg = (n, d) => { const i = args.indexOf(n); return i >= 0 && args[i + 1] ? args[i + 1] : d }; const has = (n) => args.includes(n)
const baselinePath = path.resolve(root, arg('--baseline', 'evals/baselines/m4-baseline.json')); const currentPath = path.resolve(root, arg('--current', 'evals/benchmarks/m4/stage2-summary.json')); const trendPath = arg('--record-trend', null); const deterministicOnly = has('--deterministic-only')
const load = (p, label) => { try { const v = JSON.parse(fs.readFileSync(p, 'utf8')); if (!v || typeof v !== 'object') throw new Error('not an object'); return v } catch (e) { throw Object.assign(new Error(`${label} load failed: ${e.message}`), { code: 'BENCHMARK_INPUT_INVALID' }) } }
let baseline, current; try { baseline = load(baselinePath, 'baseline'); current = load(currentPath, 'current') } catch (e) { console.log(JSON.stringify({ pass: false, status: 'FAIL', code: e.code, error: e.message }, null, 2)); process.exit(1) }
const BASELINE_SCHEMA = 'cairnline-benchmark-baseline-v1'; const errors = []; const regressions = []; const checked = []; const warnings = []
if (baseline.schemaVersion !== BASELINE_SCHEMA) errors.push(`baseline schemaVersion must be ${BASELINE_SCHEMA}`)
if (!Array.isArray(baseline.categories) || baseline.categories.length === 0) errors.push('baseline has no frozen categories'); const currentCats = Array.isArray(current.categories) ? current.categories : []; if (currentCats.length === 0) errors.push('current summary has no categories (provider failure or missing run)')
const baseMap = new Map((baseline.categories ?? []).map((c) => [c.id, c])); const curMap = new Map(currentCats.map((c) => [c.id, c])); const thresholds = { maxSuccessDrop: 0.05, maxFalseCompletionRise: 0.02, maxDurationRatio: 1.5, ...(baseline.thresholds ?? {}) }; const minRuns = Number.isFinite(baseline.minRuns) ? baseline.minRuns : 3
const required = ['code-repair', 'cross-session-memory', 'parallel-conflict', 'restart-resume', 'long-context/compaction', 'security-policy', 'memory-embedding']
const deterministicRequired = ['parallel-conflict', 'restart-resume', 'long-context/compaction', 'security-policy', 'memory-embedding']
for (const id of deterministicRequired) if (!curMap.has(id)) errors.push(`missing required deterministic category: ${id}`)
const allowedMissingReal = new Set(['code-repair', 'cross-session-memory'])
if (!deterministicOnly) for (const id of required) if (!curMap.has(id) && !allowedMissingReal.has(id)) errors.push(`missing required category: ${id}`)
const num = (v) => typeof v === 'number' && Number.isFinite(v)
// Generic capability checks
function capabilityCheck(id, c, b) {
  if (!c) { errors.push(`missing category ${id}`); return }
  const v = c.cairnline ?? {}; let ok = false, detail = ''
  if (id === 'parallel-conflict') { ok = v.pass === true; detail = `pass=${v.pass}` }
  else if (id === 'restart-resume') { ok = v.deterministicPass === true && v.realHostKillPass === true; detail = `deterministicPass=${v.deterministicPass}, realHostKillPass=${v.realHostKillPass}` }
  else if (id === 'security-policy') { const s = v.summary ?? {}; ok = num(s.failed) && s.failed === 0 && num(s.passed) && s.passed >= 4; detail = `passed=${s.passed}, failed=${s.failed}` }
  else if (id === 'long-context/compaction') { ok = num(v.skillCatalogReductionPct) && v.skillCatalogReductionPct > 0 && num(v.schemaTokens); detail = `skillCatalogReductionPct=${v.skillCatalogReductionPct}, schemaTokens=${v.schemaTokens}`; if (b?.cairnline && num(b.cairnline.schemaTokens) && num(v.schemaTokens) && v.schemaTokens > b.cairnline.schemaTokens * 1.1) { regressions.push({ category: id, metric: 'schemaTokens', baseline: b.cairnline.schemaTokens, current: v.schemaTokens, message: 'schema tokens rose >10% over baseline' }) } }
  else if (id === 'memory-embedding') { ok = v.pass === true; detail = `pass=${v.pass}` }
  checked.push({ category: id, kind: 'capability', ok, detail }); if (!ok) regressions.push({ category: id, metric: 'capability', baseline: 'pass', current: detail, message: `capability regression in ${id}: ${detail}` })
}
for (const id of deterministicRequired) capabilityCheck(id, curMap.get(id), baseMap.get(id))
if (!deterministicOnly) {
  for (const id of ['code-repair', 'cross-session-memory']) {
    const cur = curMap.get(id); const base = baseMap.get(id); if (!cur) { errors.push(`missing real-provider category: ${id}`); continue } if (!base) { errors.push(`baseline missing category: ${id}`); continue }
    const cv = cur.cairnline ?? {}; const bv = base.cairnline ?? {}
    if (!num(cv.runs) || cv.runs < minRuns) errors.push(`${id}: insufficient current runs (${cv.runs} < ${minRuns})`)
    for (const m of ['taskSuccessRate', 'falseCompletionRate', 'meanDurationMs']) if (!num(cv[m])) errors.push(`${id}: current metric missing/non-numeric: ${m}`)
    if (!num(bv.taskSuccessRate) || !num(bv.falseCompletionRate) || !num(bv.meanDurationMs)) { errors.push(`${id}: baseline metric missing`); continue }
    const sr = num(cv.taskSuccessRate) ? cv.taskSuccessRate : 0; const fr = num(cv.falseCompletionRate) ? cv.falseCompletionRate : 1; const durRatio = num(cv.meanDurationMs) && bv.meanDurationMs > 0 ? cv.meanDurationMs / bv.meanDurationMs : null
    const drop = sr < bv.taskSuccessRate - thresholds.maxSuccessDrop; const fcRise = fr > bv.falseCompletionRate + thresholds.maxFalseCompletionRise; const slow = durRatio !== null && durRatio > thresholds.maxDurationRatio
    checked.push({ category: id, kind: 'real-AB', taskSuccessRate: sr, baselineTaskSuccessRate: bv.taskSuccessRate, falseCompletionRate: fr, baselineFalseCompletionRate: bv.falseCompletionRate, durationRatio: durRatio, ok: !drop && !fcRise && !slow })
    if (drop) regressions.push({ category: id, metric: 'taskSuccessRate', baseline: bv.taskSuccessRate, current: sr, message: `success rate dropped by ${(bv.taskSuccessRate - sr).toFixed(4)} > ${thresholds.maxSuccessDrop}` })
    if (fcRise) regressions.push({ category: id, metric: 'falseCompletionRate', baseline: bv.falseCompletionRate, current: fr, message: `false completion rate rose by ${(fr - bv.falseCompletionRate).toFixed(4)} > ${thresholds.maxFalseCompletionRise}` })
    if (slow) regressions.push({ category: id, metric: 'meanDurationMs', baseline: bv.meanDurationMs, current: cv.meanDurationMs, ratio: durRatio, message: `duration ratio ${durRatio.toFixed(2)} > ${thresholds.maxDurationRatio} (warning/regression threshold)` })
  }
}
const pass = errors.length === 0 && regressions.length === 0; const status = pass ? 'PASS' : 'FAIL'; const result = { generatedAt: new Date().toISOString(), kind: 'm4-benchmark-gate-result-v1', status, pass, baselinePath, currentPath, baselineVersion: baseline.schemaVersion, baselineCommit: baseline.commit ?? null, deterministicOnly, thresholds, minRuns, errors, regressions, warnings, checked, currentVerdict: current.verdict ?? null }
if (trendPath) { const tp = path.resolve(root, trendPath); let arr = []; try { if (fs.existsSync(tp)) { const parsed = JSON.parse(fs.readFileSync(tp, 'utf8')); arr = Array.isArray(parsed) ? parsed : Array.isArray(parsed.runs) ? parsed.runs : [] } } catch {} arr.push({ at: result.generatedAt, status, pass, baselineCommit: result.baselineCommit, currentVerdict: current.verdict ?? null, regressions: regressions.map((r) => `${r.category}:${r.metric}`), errors }); fs.mkdirSync(path.dirname(tp), { recursive: true }); fs.writeFileSync(tp, JSON.stringify({ version: 1, updatedAt: result.generatedAt, runs: arr }, null, 2) + '\n', 'utf8') }
console.log(JSON.stringify(result, null, 2)); if (!pass) process.exit(1)
