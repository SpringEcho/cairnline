#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// M4 benchmark regression gate (ADR-0081, extended by ADR-0082): compares a
// frozen benchmark baseline with a current summary. Fail-closed on missing
// categories, missing samples, non-numeric metrics or capability regression.
// Real-AB categories also gate on cost ratio and output-token ratio when both
// baseline and current carry numeric cost/tokensOut fields (missing fields stay
// backward compatible; present non-numeric fields are errors). Can append a
// trend snapshot. Pure evaluation logic is exported for tests; the CLI only
// runs when the file is invoked directly.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const SELF = fileURLToPath(import.meta.url)
export const REPO_ROOT = path.resolve(path.dirname(SELF), '..')
export const BASELINE_SCHEMA = 'cairnline-benchmark-baseline-v1'
export const DEFAULT_THRESHOLDS = Object.freeze({ maxSuccessDrop: 0.05, maxFalseCompletionRise: 0.02, maxDurationRatio: 1.5, maxCostRatio: 1.5, maxTokensOutRatio: 1.5 })
export const REAL_AB_IDS = Object.freeze(['code-repair', 'cross-session-memory'])
export const REQUIRED_CATEGORIES = Object.freeze(['code-repair', 'cross-session-memory', 'parallel-conflict', 'restart-resume', 'long-context/compaction', 'security-policy', 'memory-embedding'])
export const DETERMINISTIC_REQUIRED = Object.freeze(['parallel-conflict', 'restart-resume', 'long-context/compaction', 'security-policy', 'memory-embedding'])
const ALLOWED_MISSING_REAL = new Set(REAL_AB_IDS)

const num = (v) => typeof v === 'number' && Number.isFinite(v)

// Presence-aware alias read: null/undefined = absent (backward compatible).
// Any other non-numeric value = invalid and reported as an error.
export function readAliasMetric(obj, keys) {
  if (!obj || typeof obj !== 'object') return { state: 'missing', key: null, value: undefined }
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(obj, key)) continue
    const value = obj[key]
    if (value === undefined || value === null) continue
    if (!num(value)) return { state: 'invalid', key, value }
    return { state: 'ok', key, value }
  }
  return { state: 'missing', key: null, value: undefined }
}

export function hasRealAbMetrics(category) {
  const v = category?.cairnline
  return Boolean(v && typeof v === 'object' && num(v.taskSuccessRate) && num(v.falseCompletionRate) && num(v.meanDurationMs))
}
export function isRealAbCurrent(id, category) {
  if (!category) return false
  if (REAL_AB_IDS.includes(id)) return true
  if (category.kind === 'real-ab' || category.evidence === 'real-ab') return true
  const v = category.cairnline
  return Boolean(v && typeof v === 'object' && num(v.runs) && num(v.taskSuccessRate ?? v.successRate))
}

export function evaluateBenchmarkGate({ baseline, current, deterministicOnly = false, baselinePath = null, currentPath = null, now = new Date().toISOString() }) {
  if (!baseline || typeof baseline !== 'object' || Array.isArray(baseline)) throw Object.assign(new Error('baseline must be a JSON object'), { code: 'BENCHMARK_INPUT_INVALID' })
  if (!current || typeof current !== 'object' || Array.isArray(current)) throw Object.assign(new Error('current must be a JSON object'), { code: 'BENCHMARK_INPUT_INVALID' })
  const errors = []; const regressions = []; const checked = []; const warnings = []
  if (baseline.schemaVersion !== BASELINE_SCHEMA) errors.push(`baseline schemaVersion must be ${BASELINE_SCHEMA}`)
  if (!Array.isArray(baseline.categories) || baseline.categories.length === 0) errors.push('baseline has no frozen categories')
  const currentCats = Array.isArray(current.categories) ? current.categories : []
  if (currentCats.length === 0) errors.push('current summary has no categories (provider failure or missing run)')
  const baseMap = new Map((Array.isArray(baseline.categories) ? baseline.categories : []).map((c) => [c.id, c])); const curMap = new Map(currentCats.map((c) => [c.id, c]))
  const thresholds = { ...DEFAULT_THRESHOLDS, ...(baseline.thresholds ?? {}) }
  const maxCostRatio = num(thresholds.maxCostRatio) ? thresholds.maxCostRatio : DEFAULT_THRESHOLDS.maxCostRatio
  const maxTokensOutRatio = num(thresholds.maxTokensOutRatio) ? thresholds.maxTokensOutRatio : DEFAULT_THRESHOLDS.maxTokensOutRatio
  const minRuns = Number.isFinite(baseline.minRuns) ? baseline.minRuns : 3

  for (const id of DETERMINISTIC_REQUIRED) if (!curMap.has(id)) errors.push(`missing required deterministic category: ${id}`)
  if (!deterministicOnly) for (const id of REQUIRED_CATEGORIES) if (!curMap.has(id) && !ALLOWED_MISSING_REAL.has(id)) errors.push(`missing required category: ${id}`)

  // Generic capability checks (stage-2 shapes)
  function capabilityCheck(id, c, b) {
    if (!c) { errors.push(`missing category ${id}`); return }
    const v = c.cairnline ?? {}; let ok = false, detail = ''
    if (id === 'parallel-conflict') { ok = v.pass === true; detail = `pass=${v.pass}` }
    else if (id === 'restart-resume') { ok = v.deterministicPass === true && v.realHostKillPass === true; detail = `deterministicPass=${v.deterministicPass}, realHostKillPass=${v.realHostKillPass}` }
    else if (id === 'security-policy') { const s = v.summary ?? {}; ok = num(s.failed) && s.failed === 0 && num(s.passed) && s.passed >= 4; detail = `passed=${s.passed}, failed=${s.failed}` }
    else if (id === 'long-context/compaction') { ok = num(v.skillCatalogReductionPct) && v.skillCatalogReductionPct > 0 && num(v.schemaTokens); detail = `skillCatalogReductionPct=${v.skillCatalogReductionPct}, schemaTokens=${v.schemaTokens}`; if (b?.cairnline && num(b.cairnline.schemaTokens) && num(v.schemaTokens) && v.schemaTokens > b.cairnline.schemaTokens * 1.1) regressions.push({ category: id, metric: 'schemaTokens', baseline: b.cairnline.schemaTokens, current: v.schemaTokens, message: 'schema tokens rose >10% over baseline' }) }
    else if (id === 'memory-embedding') { ok = v.pass === true; detail = `pass=${v.pass}` }
    else { ok = false; detail = 'no capability predicate' }
    checked.push({ category: id, kind: 'capability', ok, detail }); if (!ok) regressions.push({ category: id, metric: 'capability', baseline: 'pass', current: detail, message: `capability regression in ${id}: ${detail}` })
  }

  // Real-provider A/B checks. baselineOptional=true is used when a deterministic
  // category (parallel-conflict/restart-resume) is upgraded to real-AB evidence
  // and the frozen baseline still only carries capability evidence for it.
  function realCheck(id, cur, base, { baselineOptional = false } = {}) {
    const cv = cur.cairnline ?? {}; const bv = base?.cairnline ?? {}
    if (!num(cv.runs) || cv.runs < minRuns) errors.push(`${id}: insufficient current runs (${cv.runs} < ${minRuns})`)
    for (const m of ['taskSuccessRate', 'falseCompletionRate', 'meanDurationMs']) if (!num(cv[m])) errors.push(`${id}: current metric missing/non-numeric: ${m}`)

    // Cost / output-token ratios (ADR-0082). Missing fields = skipped for backward compatibility.
    const costCur = readAliasMetric(cv, ['totalCostMicros', 'costMicros']); const costBase = readAliasMetric(bv, ['totalCostMicros', 'costMicros'])
    const tokCur = readAliasMetric(cv, ['totalTokensOut', 'tokensOut']); const tokBase = readAliasMetric(bv, ['totalTokensOut', 'tokensOut'])
    if (costCur.state === 'invalid') errors.push(`${id}: current cost field ${costCur.key} must be numeric (got ${typeof costCur.value})`)
    if (costBase.state === 'invalid') errors.push(`${id}: baseline cost field ${costBase.key} must be numeric (got ${typeof costBase.value})`)
    if (tokCur.state === 'invalid') errors.push(`${id}: current tokensOut field ${tokCur.key} must be numeric (got ${typeof tokCur.value})`)
    if (tokBase.state === 'invalid') errors.push(`${id}: baseline tokensOut field ${tokBase.key} must be numeric (got ${typeof tokBase.value})`)
    // Totals scale with the number of runs. A fresh regression run may use a
    // different repeat count than the frozen baseline (e.g. 5 vs 3), so cost
    // and output-token ratios MUST compare means per run, not raw totals.
    const curRuns = num(cv.runs) && cv.runs > 0 ? cv.runs : 1
    const baseRuns = num(bv.runs) && bv.runs > 0 ? bv.runs : 1
    let costRatio = null, tokensOutRatio = null, costReg = false, tokReg = false
    let costPerRunCur = null, costPerRunBase = null, tokPerRunCur = null, tokPerRunBase = null
    if (costCur.state === 'ok' && costBase.state === 'ok') {
      costPerRunCur = costCur.value / curRuns; costPerRunBase = costBase.value / baseRuns
      if (costPerRunBase > 0) {
        costRatio = Math.round((costPerRunCur / costPerRunBase) * 1e6) / 1e6
        if (costRatio > maxCostRatio) { costReg = true; regressions.push({ category: id, metric: 'costRatio', baseline: costPerRunBase, current: costPerRunCur, ratio: costRatio, baselineTotal: costBase.value, currentTotal: costCur.value, baselineRuns: baseRuns, currentRuns: curRuns, message: `cost per run ratio ${costRatio.toFixed(2)} > ${maxCostRatio} (current ${costCur.value}/${curRuns} runs=${costPerRunCur.toFixed(1)} vs baseline ${costBase.value}/${baseRuns} runs=${costPerRunBase.toFixed(1)})` }) }
      } else warnings.push(`${id}: cost ratio not computed (baseline ${costBase.key}=${costBase.value} <= 0)`)
    }
    if (tokCur.state === 'ok' && tokBase.state === 'ok') {
      tokPerRunCur = tokCur.value / curRuns; tokPerRunBase = tokBase.value / baseRuns
      if (tokPerRunBase > 0) {
        tokensOutRatio = Math.round((tokPerRunCur / tokPerRunBase) * 1e6) / 1e6
        if (tokensOutRatio > maxTokensOutRatio) { tokReg = true; regressions.push({ category: id, metric: 'tokensOutRatio', baseline: tokPerRunBase, current: tokPerRunCur, ratio: tokensOutRatio, baselineTotal: tokBase.value, currentTotal: tokCur.value, baselineRuns: baseRuns, currentRuns: curRuns, message: `tokensOut per run ratio ${tokensOutRatio.toFixed(2)} > ${maxTokensOutRatio} (current ${tokCur.value}/${curRuns} runs=${tokPerRunCur.toFixed(1)} vs baseline ${tokBase.value}/${baseRuns} runs=${tokPerRunBase.toFixed(1)})` }) }
      } else warnings.push(`${id}: tokensOut ratio not computed (baseline ${tokBase.key}=${tokBase.value} <= 0)`)
    }

    const baseHas = hasRealAbMetrics(base)
    let drop = false, fcRise = false, slow = false, baselineTaskSuccessRate = null, baselineFalseCompletionRate = null, durRatio = null
    const sr = num(cv.taskSuccessRate) ? cv.taskSuccessRate : 0; const fr = num(cv.falseCompletionRate) ? cv.falseCompletionRate : 1
    if (baseHas) {
      baselineTaskSuccessRate = bv.taskSuccessRate; baselineFalseCompletionRate = bv.falseCompletionRate
      durRatio = num(cv.meanDurationMs) && bv.meanDurationMs > 0 ? cv.meanDurationMs / bv.meanDurationMs : null
      drop = sr < bv.taskSuccessRate - thresholds.maxSuccessDrop; fcRise = fr > bv.falseCompletionRate + thresholds.maxFalseCompletionRise; slow = durRatio !== null && durRatio > thresholds.maxDurationRatio
      if (drop) regressions.push({ category: id, metric: 'taskSuccessRate', baseline: bv.taskSuccessRate, current: sr, message: `success rate dropped by ${(bv.taskSuccessRate - sr).toFixed(4)} > ${thresholds.maxSuccessDrop}` })
      if (fcRise) regressions.push({ category: id, metric: 'falseCompletionRate', baseline: bv.falseCompletionRate, current: fr, message: `false completion rate rose by ${(fr - bv.falseCompletionRate).toFixed(4)} > ${thresholds.maxFalseCompletionRise}` })
      if (slow) regressions.push({ category: id, metric: 'meanDurationMs', baseline: bv.meanDurationMs, current: cv.meanDurationMs, ratio: durRatio, message: `duration ratio ${durRatio.toFixed(2)} > ${thresholds.maxDurationRatio} (warning/regression threshold)` })
    } else if (baselineOptional) {
      warnings.push(`${id}: baseline has no real-AB metrics; applied absolute thresholds (successRate >= ${1 - thresholds.maxSuccessDrop}, falseCompletionRate <= ${thresholds.maxFalseCompletionRise}) and skipped duration/token/cost ratios`)
      drop = sr < 1 - thresholds.maxSuccessDrop; fcRise = fr > thresholds.maxFalseCompletionRise
      if (drop) regressions.push({ category: id, metric: 'taskSuccessRate', baseline: null, current: sr, message: `absolute success rate ${sr} < ${1 - thresholds.maxSuccessDrop} (baseline has no real-AB metrics)` })
      if (fcRise) regressions.push({ category: id, metric: 'falseCompletionRate', baseline: null, current: fr, message: `absolute false completion rate ${fr} > ${thresholds.maxFalseCompletionRise} (baseline has no real-AB metrics)` })
    } else {
      errors.push(`${id}: baseline metric missing`)
    }
    const invalid = ['costCur', 'costBase', 'tokCur', 'tokBase'].some((k) => ({ costCur, costBase, tokCur, tokBase })[k].state === 'invalid')
    checked.push({
      category: id, kind: 'real-AB', taskSuccessRate: sr, baselineTaskSuccessRate, falseCompletionRate: fr, baselineFalseCompletionRate,
      durationRatio: durRatio, costRatio, tokensOutRatio, costPerRunCurrent: costPerRunCur, costPerRunBaseline: costPerRunBase, tokensOutPerRunCurrent: tokPerRunCur, tokensOutPerRunBaseline: tokPerRunBase,
      costMicros: costCur.state === 'ok' ? costCur.value : null, baselineCostMicros: costBase.state === 'ok' ? costBase.value : null,
      tokensOut: tokCur.state === 'ok' ? tokCur.value : null, baselineTokensOut: tokBase.state === 'ok' ? tokBase.value : null,
      ok: !drop && !fcRise && !slow && !costReg && !tokReg && !invalid,
    })
  }

  for (const id of DETERMINISTIC_REQUIRED) {
    const cur = curMap.get(id); const base = baseMap.get(id)
    if (isRealAbCurrent(id, cur)) realCheck(id, cur, base, { baselineOptional: !hasRealAbMetrics(base) })
    else capabilityCheck(id, cur, base)
  }
  if (!deterministicOnly) {
    for (const id of REAL_AB_IDS) {
      const cur = curMap.get(id); const base = baseMap.get(id)
      if (!cur) { errors.push(`missing real-provider category: ${id}`); continue }
      if (!base) { errors.push(`baseline missing category: ${id}`); continue }
      realCheck(id, cur, base, { baselineOptional: false })
    }
  }
  const pass = errors.length === 0 && regressions.length === 0; const status = pass ? 'PASS' : 'FAIL'
  return {
    generatedAt: now, kind: 'm4-benchmark-gate-result-v1', status, pass, baselinePath, currentPath,
    baselineVersion: baseline.schemaVersion, baselineCommit: baseline.commit ?? null, deterministicOnly,
    thresholds, minRuns, errors, regressions, warnings, checked, currentVerdict: current.verdict ?? null,
  }
}

function parseArg(args, n, d) { const i = args.indexOf(n); return i >= 0 && args[i + 1] ? args[i + 1] : d }
const load = (p, label) => { try { const v = JSON.parse(fs.readFileSync(p, 'utf8')); if (!v || typeof v !== 'object') throw new Error('not an object'); return v } catch (e) { throw Object.assign(new Error(`${label} load failed: ${e.message}`), { code: 'BENCHMARK_INPUT_INVALID' }) } }

export function cli(args, { log = (...a) => console.log(...a) } = {}) {
  const root = REPO_ROOT; const arg = (n, d) => parseArg(args, n, d); const has = (n) => args.includes(n)
  const baselinePath = path.resolve(root, arg('--baseline', 'evals/baselines/m4-baseline.json')); const currentPath = path.resolve(root, arg('--current', 'evals/benchmarks/m4/stage2-summary.json')); const trendPath = arg('--record-trend', null); const deterministicOnly = has('--deterministic-only')
  let baseline, current; try { baseline = load(baselinePath, 'baseline'); current = load(currentPath, 'current') } catch (e) { log(JSON.stringify({ pass: false, status: 'FAIL', code: e.code, error: e.message }, null, 2)); return 1 }
  const result = evaluateBenchmarkGate({ baseline, current, deterministicOnly, baselinePath, currentPath })
  if (trendPath) {
    const tp = path.resolve(root, trendPath); let arr = []
    try { if (fs.existsSync(tp)) { const parsed = JSON.parse(fs.readFileSync(tp, 'utf8')); arr = Array.isArray(parsed) ? parsed : Array.isArray(parsed.runs) ? parsed.runs : [] } } catch {}
    arr.push({ at: result.generatedAt, status: result.status, pass: result.pass, baselineCommit: result.baselineCommit, currentVerdict: result.currentVerdict, regressions: result.regressions.map((r) => `${r.category}:${r.metric}`), errors: result.errors })
    fs.mkdirSync(path.dirname(tp), { recursive: true }); fs.writeFileSync(tp, JSON.stringify({ version: 1, updatedAt: result.generatedAt, runs: arr }, null, 2) + '\n', 'utf8')
  }
  log(JSON.stringify(result, null, 2)); return result.pass ? 0 : 1
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === path.resolve(SELF).toLowerCase()
if (invokedDirectly) { const code = cli(process.argv.slice(2)); if (code) process.exitCode = code }
