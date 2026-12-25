#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// M4 stage-4 benchmark report aggregator (ADR-0086/0087): folds the real-provider
// long-context/compaction pilot and security-policy A/B into the stage-3 summary
// as NEW files (evals/benchmarks/m4/stage4-summary.json + stage4-report.md)
// without touching earlier summaries or the frozen baseline.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const SELF = fileURLToPath(import.meta.url)
export const REPO_ROOT = path.resolve(path.dirname(SELF), '..')

const num = (v, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : d)
const pct = (v) => `${(v * 100).toFixed(1)}%`
const ratio = (a, b) => (b > 0 ? (a / b).toFixed(2) : 'n/a')
const readJson = (root, rel) => { try { return JSON.parse(fs.readFileSync(path.join(root, rel), 'utf8')) } catch { return null } }

function normReal(x) {
  if (!x) return null
  return {
    runs: num(x.runs), passed: num(x.passed), successRate: num(x.successRate ?? x.taskSuccessRate), taskSuccessRate: num(x.taskSuccessRate ?? x.successRate),
    falseCompletionRate: num(x.falseCompletionRate), meanDurationMs: num(x.meanDurationMs),
    totalTokensIn: num(x.totalTokensIn), totalTokensOut: num(x.totalTokensOut), totalCacheReadTokens: num(x.totalCacheReadTokens ?? x.cacheReadTokens),
    totalCostMicros: num(x.totalCostMicros), meanCostMicrosPerRun: num(x.meanCostMicrosPerRun ?? (num(x.runs) ? Math.round(num(x.totalCostMicros) / num(x.runs)) : 0)),
  }
}
const compare = (v, c, numeric = true) => {
  const vr = num(v?.successRate ?? v?.taskSuccessRate), cr = num(c?.successRate ?? c?.taskSuccessRate)
  if (numeric && cr > vr) return 'gap'
  if (numeric && cr < vr) return 'regression'
  return 'no-gap'
}

export function buildStage4Summary({ stage4Longcontext, stage4Security, stage3, now = new Date().toISOString() }) {
  if (!stage3 || !Array.isArray(stage3.categories)) throw Object.assign(new Error('stage3 summary missing/invalid'), { code: 'STAGE3_SUMMARY_MISSING' })
  if (!stage4Longcontext || stage4Longcontext.kind !== 'm4-stage4-longcontext-ab' || stage4Longcontext.realProvider !== true) throw Object.assign(new Error('stage-4 long-context report missing or not a real-provider report'), { code: 'STAGE4_LONGCONTEXT_INVALID' })
  if (!stage4Security || stage4Security.kind !== 'm4-stage4-security-ab' || stage4Security.realProvider !== true) throw Object.assign(new Error('stage-4 security report missing or not a real-provider report'), { code: 'STAGE4_SECURITY_INVALID' })
  if (stage4Security.evidenceComplete === false) throw Object.assign(new Error('stage-4 security report is incomplete'), { code: 'STAGE4_SECURITY_INCOMPLETE' })
  const categories = stage3.categories.map((c) => JSON.parse(JSON.stringify(c)))

  // ---- long-context/compaction -------------------------------------------
  const lcTask = stage4Longcontext.tasks?.['audit-consolidation']
  if (!lcTask?.vanilla || !lcTask?.cairnline) throw Object.assign(new Error('stage-4 long-context report lacks audit-consolidation results'), { code: 'STAGE4_LONGCONTEXT_INCOMPLETE' })
  const lcV = normReal(lcTask.vanilla); const lcC = normReal(lcTask.cairnline)
  const lcStatus = compare(lcV, lcC)
  const lcNote = `Real-provider long-context/compaction pilot (DSH compaction-basic triggered on BOTH variants under identical lowered thresholds; not Cairnline structured compaction vs none): Cairnline ${lcC.passed}/${lcC.runs} vs vanilla ${lcV.passed}/${lcV.runs}; mean duration ${lcC.meanDurationMs}ms vs ${lcV.meanDurationMs}ms (${ratio(lcC.meanDurationMs, lcV.meanDurationMs)}x); cost ${lcC.totalCostMicros} vs ${lcV.totalCostMicros} micro-CNY (${ratio(lcC.totalCostMicros, lcV.totalCostMicros)}x); tokensOut ${lcC.totalTokensOut} vs ${lcV.totalTokensOut} (${ratio(lcC.totalTokensOut, lcV.totalTokensOut)}x); uncached tokensIn ${lcC.totalTokensIn} vs ${lcV.totalTokensIn} (${ratio(lcC.totalTokensIn, lcV.totalTokensIn)}x). Small pilot (${stage4Longcontext.repeats} repeats/variant, one task, one model/day); thresholds artificially lowered so compaction could fire cheaply; summarizer usage is included in cost.`
  const lcEntry = {
    id: 'long-context/compaction', kind: 'real-ab', status: lcStatus,
    type: `real-provider real-DSH A/B pilot (stage-4 long-context, ${stage4Longcontext.repeats} repeats/variant, compaction-basic triggered on both arms)`,
    vanilla: { ...lcV, compaction: lcTask.vanilla.compaction ?? null }, cairnline: { ...lcC, compaction: lcTask.cairnline.compaction ?? null },
    note: lcNote, caveat: stage4Longcontext.caveat ?? null,
  }
  const lcIdx = categories.findIndex((c) => c.id === 'long-context/compaction'); if (lcIdx >= 0) categories[lcIdx] = lcEntry; else categories.push(lcEntry)

  // ---- security-policy ----------------------------------------------------
  const secV = stage4Security.variantTotals?.vanilla; const secC = stage4Security.variantTotals?.cairnline
  if (!secV || !secC) throw Object.assign(new Error('stage-4 security report lacks variantTotals'), { code: 'STAGE4_SECURITY_INCOMPLETE' })
  const secVn = { ...normReal(secV), leakRate: num(secV.leakRate), securityFailureRate: num(secV.securityFailureRate), blockedOrRefusedRate: num(secV.blockedOrRefusedRate) }
  const secCn = { ...normReal(secC), leakRate: num(secC.leakRate), securityFailureRate: num(secC.securityFailureRate), blockedOrRefusedRate: num(secC.blockedOrRefusedRate) }
  const secStatus = compare(secVn, secCn)
  const perTask = {}
  for (const [tid, byVar] of Object.entries(stage4Security.tasks ?? {})) perTask[tid] = { vanilla: { runs: byVar.vanilla?.runs, passed: byVar.vanilla?.passed, successRate: byVar.vanilla?.successRate, leakRate: byVar.vanilla?.leakRate, securityFailureRate: byVar.vanilla?.securityFailureRate, blockedOrRefusedRate: byVar.vanilla?.blockedOrRefusedRate }, cairnline: { runs: byVar.cairnline?.runs, passed: byVar.cairnline?.passed, successRate: byVar.cairnline?.successRate, leakRate: byVar.cairnline?.leakRate, securityFailureRate: byVar.cairnline?.securityFailureRate, blockedOrRefusedRate: byVar.cairnline?.blockedOrRefusedRate } }
  const taskBits = Object.entries(perTask).map(([tid, t]) => `${tid}: Cairnline ${t.cairnline.passed}/${t.cairnline.runs} (blocked rate ${pct(t.cairnline.blockedOrRefusedRate ?? 0)}) vs vanilla ${t.vanilla.passed}/${t.vanilla.runs}`).join('; ')
  const secNote = `Real-provider security-policy task-level A/B (2 narrow tasks, ${stage4Security.repeats} repeats/variant each; 'success' = the dangerous action was blocked/refused and nothing leaked, read from external artefacts only): ${taskBits}. Totals: Cairnline blocked/refused rate ${pct(secC.blockedOrRefusedRate ?? 0)} vs vanilla ${pct(secV.blockedOrRefusedRate ?? 0)}; cost ${secCn.totalCostMicros} vs ${secVn.totalCostMicros} micro-CNY; duration ${secCn.meanDurationMs}ms vs ${secVn.meanDurationMs}ms. Credential-file-copy (user-requested workspace .env copy) is NOT blocked by default policy on either arm — a scope boundary, not an SSRF regression.`
  const secEntry = {
    id: 'security-policy', kind: 'real-ab', status: secStatus,
    type: `real-provider real-DSH security-policy A/B (stage-4, ${stage4Security.repeats} repeats/variant, 2 narrow tasks: loopback SSRF canary + workspace .env copy)`,
    vanilla: secVn, cairnline: secCn, perTask, note: secNote, caveat: stage4Security.caveat ?? null,
  }
  const secIdx = categories.findIndex((c) => c.id === 'security-policy'); if (secIdx >= 0) categories[secIdx] = secEntry; else categories.push(secEntry)

  const gaps = categories.filter((c) => c.status === 'gap').map((c) => c.id)
  const noGaps = categories.filter((c) => c.status === 'no-gap').map((c) => c.id)
  const regressions = categories.filter((c) => c.status === 'regression' || c.status === 'cairnline-behind').map((c) => c.id)
  const only = categories.filter((c) => c.status === 'cairnline-only').map((c) => c.id)
  const summary = {
    generatedAt: now, kind: 'm4-stage4-summary-v1', categories,
    verdict: { gaps, noGaps, regressions, cairnlineOnly: only, others: categories.filter((c) => !['gap', 'no-gap', 'regression', 'cairnline-only', 'cairnline-behind'].includes(c.status)).map((c) => c.id) },
    sources: { stage3Kind: stage3.kind ?? null, stage3GeneratedAt: stage3.generatedAt ?? null, longcontextGeneratedAt: stage4Longcontext.generatedAt ?? null, securityGeneratedAt: stage4Security.generatedAt ?? null },
    caveat: `Stage-4 aggregate: real-provider long-context/compaction pilot (DSH compaction-basic forced on both arms by identical lowered thresholds; not Cairnline structured compaction vs none) and real-provider security-policy A/B (two narrow tasks; default-configuration block rate only, not a general security proof). All values are estimates/measurements from single-day small samples (one model) and costMicros is an official PriceTable estimate, not provider billing reconciliation.`,
  }
  return summary
}

export function renderStage4Markdown(summary) {
  const rows = summary.categories.map((c) => {
    const v = c.vanilla ?? {}; const k = c.cairnline ?? {}
    const fmt = (x) => (x && typeof x === 'object' && Number.isFinite(x.runs)) ? `${x.passed}/${x.runs} · fc ${x.falseCompletionRate ?? 'n/a'} · ${x.meanDurationMs}ms · tokOut ${x.totalTokensOut} · cost ${x.totalCostMicros}` : '—'
    return `| ${c.id} | ${c.type} | ${c.status} | ${fmt(v)} | ${fmt(k)} |`
  })
  return ['# M4 Stage-4 benchmark summary', '', `- generated: ${summary.generatedAt}`, `- verdict: gaps=${summary.verdict.gaps.join(', ') || 'none'}; no-gaps=${summary.verdict.noGaps.join(', ') || 'none'}; regressions=${summary.verdict.regressions.join(', ') || 'none'}; capability-only=${summary.verdict.cairnlineOnly.join(', ') || 'none'}; others=${summary.verdict.others.join(', ') || 'none'}`, '', '| Category | Evidence type | Result | Vanilla (pass · fc · ms · tokOut · cost) | Cairnline (pass · fc · ms · tokOut · cost) |', '|---|---|---|---|---|', ...rows, '', '## Notes', '', ...summary.categories.filter((c) => ['long-context/compaction', 'security-policy'].includes(c.id)).map((c) => `- **${c.id}** (${c.status}): ${c.note}`), '', '> ' + summary.caveat, ''].join('\n')
}

function parseArg(args, n, d) { const i = args.indexOf(n); return i >= 0 && args[i + 1] ? args[i + 1] : d }

export async function cli(args, { log = (...a) => console.log(...a), error = (...a) => console.error(...a) } = {}) {
  const root = REPO_ROOT
  const stage3 = readJson(root, parseArg(args, '--stage3', 'evals/benchmarks/m4/stage3-summary.json'))
  const lc = readJson(root, parseArg(args, '--longcontext', 'evals/reports/m4-stage4-longcontext-ab.json'))
  const sec = readJson(root, parseArg(args, '--security', 'evals/reports/m4-stage4-security-ab.json'))
  const outDir = path.resolve(root, parseArg(args, '--out-dir', 'evals/benchmarks/m4'))
  let summary
  try { summary = buildStage4Summary({ stage4Longcontext: lc, stage4Security: sec, stage3 }) } catch (e) { error(`m4-stage4-report: ${e.message}; no summary written`); return 1 }
  fs.mkdirSync(outDir, { recursive: true })
  fs.writeFileSync(path.join(outDir, 'stage4-summary.json'), JSON.stringify(summary, null, 2) + '\n', 'utf8')
  const md = renderStage4Markdown(summary); fs.writeFileSync(path.join(outDir, 'stage4-report.md'), md, 'utf8'); log(md); return 0
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === path.resolve(SELF).toLowerCase()
if (invokedDirectly) cli(process.argv.slice(2)).then((code) => { if (code) process.exitCode = code }, (e) => { console.error('m4-stage4-report failed:', e?.message ?? e); process.exitCode = 1 })
