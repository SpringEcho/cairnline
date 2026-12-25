#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// M4 stage-3 benchmark report aggregator (ADR-0082): folds real-provider
// stage-3 A/B results (parallel-conflict, restart-resume) into a NEW summary
// (evals/benchmarks/m4/stage3-summary.json) without touching the frozen
// stage-2 summary or baseline. Refuses to write anything unless a REAL
// (non-self-test) stage-3 report with runs for both variants exists.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const SELF = fileURLToPath(import.meta.url)
export const REPO_ROOT = path.resolve(path.dirname(SELF), '..')
export const STAGE3_REAL_TASKS = ['parallel-conflict', 'restart-resume']
export const VARIANTS = ['vanilla', 'cairnline']

const sum = (arr, pick) => arr.reduce((acc, x) => acc + (Number.isFinite(pick(x)) ? pick(x) : 0), 0)
function summarize(runs) {
  const n = runs.length; const passed = runs.filter((r) => r.verdict === 'pass').length
  const totalCostMicros = sum(runs, (r) => r.costMicros)
  return {
    runs: n, passed, successRate: n ? passed / n : 0, taskSuccessRate: n ? passed / n : 0,
    falseCompletionRate: n ? runs.filter((r) => r.falseCompletion).length / n : 0,
    meanDurationMs: n ? Math.round(sum(runs, (r) => r.durationMs) / n) : null,
    totalTokensIn: sum(runs, (r) => r.tokensIn), totalTokensOut: sum(runs, (r) => r.tokensOut),
    totalCostMicros, meanCostMicrosPerRun: n ? Math.round(totalCostMicros / n) : null,
  }
}
const fx = (x) => (Number.isFinite(x) ? x : 'n/a')

export function buildStage3Summary({ stage3, stage2, now = new Date().toISOString() }) {
  if (!stage3 || typeof stage3 !== 'object') throw Object.assign(new Error('stage-3 report missing'), { code: 'STAGE3_REPORT_MISSING' })
  if (stage3.kind !== 'm4-stage3-ab' || stage3.realProvider !== true) throw Object.assign(new Error(`stage-3 report is not a real-provider A/B report (kind=${stage3.kind}, realProvider=${stage3.realProvider})`), { code: 'STAGE3_REPORT_NOT_REAL' })
  if (!Array.isArray(stage3.runs) || stage3.runs.length === 0) throw Object.assign(new Error('stage-3 report has no runs'), { code: 'STAGE3_REPORT_EMPTY' })
  if (!stage2 || !Array.isArray(stage2.categories) || stage2.categories.length === 0) throw Object.assign(new Error('stage-2 summary missing/invalid categories'), { code: 'STAGE2_SUMMARY_MISSING' })
  const categories = stage2.categories.map((c) => JSON.parse(JSON.stringify(c)))
  const repeats = Number.isFinite(stage3.repeats) ? stage3.repeats : null
  for (const id of STAGE3_REAL_TASKS) {
    const by = {}
    for (const variant of VARIANTS) {
      const rr = stage3.runs.filter((r) => r.taskId === id && r.variant === variant)
      if (rr.length === 0) throw Object.assign(new Error(`stage-3 report has no runs for ${id}/${variant}`), { code: 'STAGE3_REPORT_INCOMPLETE' })
      by[variant] = summarize(rr)
    }
    const v = by.vanilla; const c = by.cairnline
    const idx = categories.findIndex((x) => x.id === id)
    const cap = idx >= 0 && categories[idx].cairnline && typeof categories[idx].cairnline === 'object' ? categories[idx].cairnline : {}
    let status; if (c.taskSuccessRate > v.taskSuccessRate) status = 'gap'; else if (c.taskSuccessRate < v.taskSuccessRate) status = 'cairnline-behind'; else status = c.taskSuccessRate >= 1 ? 'no-gap' : 'no-difference'
    const missed = id === 'restart-resume' ? stage3.runs.filter((r) => r.taskId === id && r.kill?.killMissed).length : 0
    let note = `Real-provider task A/B: Cairnline ${c.passed}/${c.runs} vs vanilla ${v.passed}/${v.runs}; falseCompletion ${c.falseCompletionRate} vs ${v.falseCompletionRate}; mean duration ${fx(c.meanDurationMs)}ms vs ${fx(v.meanDurationMs)}ms; tokensOut ${c.totalTokensOut} vs ${v.totalTokensOut}; costMicros ${c.totalCostMicros} vs ${v.totalCostMicros}. Vanilla was allowed its own serial strategy; acceptance checks final files only.`
    if (id === 'restart-resume') note += ` Both variants were killed mid-task and resumed via the same DSH headless session (--session-id); kill-missed runs: ${missed}/${c.runs + v.runs}.`
    const entry = {
      id, type: `real-provider real-DSH A/B (stage-3${repeats ? ', ' + repeats + ' repeats/variant' : ''})`, status,
      vanilla: { ...v }, cairnline: { ...cap, ...c }, note,
    }
    if (idx >= 0) categories[idx] = entry; else categories.push(entry)
  }
  const gaps = categories.filter((c) => c.status === 'gap').map((c) => c.id)
  const noGaps = categories.filter((c) => c.status === 'no-gap').map((c) => c.id)
  const only = categories.filter((c) => c.status === 'cairnline-only').map((c) => c.id)
  const summary = {
    generatedAt: now, kind: 'm4-stage3-summary-v1', categories,
    verdict: { gaps, noGaps, cairnlineOnly: only, others: categories.filter((c) => !['gap', 'no-gap', 'cairnline-only'].includes(c.status)).map((c) => c.id) },
    source: { stage2Kind: stage2.kind ?? null, stage2GeneratedAt: stage2.generatedAt ?? null, stage3GeneratedAt: stage3.generatedAt ?? null },
    caveat: `Stage-3 summary: parallel-conflict and restart-resume are now real-provider head-to-head task A/B on real DSH headless (vanilla vs DSH+Cairnline), folded over the stage-2 categories, which are carried over unchanged. ${stage3.caveat ?? ''}`.trim(),
  }
  return summary
}

export function renderStage3SummaryMarkdown(summary) {
  const rows = summary.categories.map((c) => {
    const v = c.vanilla ?? {}; const k = c.cairnline ?? {}
    const fmt = (x) => (x && typeof x === 'object' && Number.isFinite(x.runs)) ? `${x.passed}/${x.runs} · fc ${x.falseCompletionRate} · ${x.meanDurationMs}ms · tokOut ${x.totalTokensOut} · cost ${x.totalCostMicros}` : '—'
    return `| ${c.id} | ${c.type} | ${c.status} | ${fmt(v)} | ${fmt(k)} |`
  })
  return ['# M4 Stage-3 benchmark summary', '', `- generated: ${summary.generatedAt}`, `- verdict: gaps=${summary.verdict.gaps.join(', ') || 'none'}; no-gaps=${summary.verdict.noGaps.join(', ') || 'none'}; capability-only=${summary.verdict.cairnlineOnly.join(', ') || 'none'}; others=${summary.verdict.others.join(', ') || 'none'}`, '', '| Category | Evidence type | Result | Vanilla (pass · fc · ms · tokOut · costMicros) | Cairnline (pass · fc · ms · tokOut · costMicros) |', '|---|---|---|---|---|', ...rows, '', '## Notes', '', ...summary.categories.filter((c) => c.id === 'parallel-conflict' || c.id === 'restart-resume' || c.status === 'cairnline-behind').map((c) => `- **${c.id}** (${c.status}): ${c.note}`), '', '> ' + summary.caveat, ''].join('\n')
}

function parseArg(args, n, d) { const i = args.indexOf(n); return i >= 0 && args[i + 1] ? args[i + 1] : d }
function readJson(file) { try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return null } }

export async function cli(args, { log = (...a) => console.log(...a), error = (...a) => console.error(...a) } = {}) {
  const root = REPO_ROOT
  const stage3Path = path.resolve(root, parseArg(args, '--stage3', 'evals/reports/m4-stage3-ab.json'))
  const stage2Path = path.resolve(root, parseArg(args, '--stage2', 'evals/benchmarks/m4/stage2-summary.json'))
  const outDir = path.resolve(root, parseArg(args, '--out-dir', 'evals/benchmarks/m4'))
  const stage3 = readJson(stage3Path); const stage2 = readJson(stage2Path)
  let summary
  try { summary = buildStage3Summary({ stage3, stage2 }) } catch (e) { error(`m4-stage3-report: ${e.message}; no summary written`); return 1 }
  fs.mkdirSync(outDir, { recursive: true })
  fs.writeFileSync(path.join(outDir, 'stage3-summary.json'), JSON.stringify(summary, null, 2) + '\n', 'utf8')
  const md = renderStage3SummaryMarkdown(summary); fs.writeFileSync(path.join(outDir, 'stage3-report.md'), md, 'utf8'); log(md); return 0
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === path.resolve(SELF).toLowerCase()
if (invokedDirectly) cli(process.argv.slice(2)).then((code) => { if (code) process.exitCode = code }, (e) => { console.error('m4-stage3-report failed:', e?.message ?? e); process.exitCode = 1 })
