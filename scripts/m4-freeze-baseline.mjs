#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Freeze the current benchmark summary (stage-2 or stage-3 when real-provider
// parallel-conflict / restart-resume results exist) as the versioned M4 baseline
// consumed by m4-benchmark-gate (ADR-0081/0082). Refuses incomplete category sets.
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const arg = (n, d) => { const i = args.indexOf(n); return i >= 0 && args[i + 1] ? args[i + 1] : d }
const src = path.resolve(root, arg('--current', 'evals/benchmarks/m4/stage2-summary.json'))
const out = path.resolve(root, arg('--out', 'evals/baselines/m4-baseline.json'))
const summary = JSON.parse(fs.readFileSync(src, 'utf8'))
if (!Array.isArray(summary.categories) || summary.categories.length === 0) throw new Error('stage2 summary missing categories')
const required = ['code-repair', 'cross-session-memory', 'parallel-conflict', 'restart-resume', 'long-context/compaction', 'security-policy', 'memory-embedding']
const ids = new Set(summary.categories.map((c) => c.id))
const missing = required.filter((id) => !ids.has(id))
if (missing.length) throw new Error('cannot freeze incomplete benchmark baseline; missing: ' + missing.join(', '))

const readJson = (rel) => { try { return JSON.parse(fs.readFileSync(path.join(root, rel), 'utf8')) } catch { return null } }
const stage2 = readJson('evals/reports/m4-stage2-ab.json')
const ab = readJson('evals/reports/ab-mock.json')
const commit = (() => { try { return spawnSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8', windowsHide: true }).stdout.trim() } catch { return null } })()
const dirty = (() => { try { return spawnSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8', windowsHide: true }).stdout.trim().length > 0 } catch { return null } })()

// Real-AB categories present in the summary (fresh runs), used to derive headline metrics.
const realCats = summary.categories.filter((c) => ['code-repair', 'cross-session-memory', 'parallel-conflict', 'restart-resume', 'long-context/compaction', 'security-policy'].includes(c.id) && c.vanilla && typeof c.vanilla.runs === 'number' && c.cairnline && typeof c.cairnline.runs === 'number')
const mean = (arr) => arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null
const hasStage3Real = ['parallel-conflict', 'restart-resume'].some((id) => realCats.some((c) => c.id === id))
const samples = realCats.reduce((a, c) => a + (c.cairnline.runs || 0), 0)
const hasLongContextReal = realCats.some((c) => c.id === 'long-context/compaction')
const hasSecurityReal = realCats.some((c) => c.id === 'security-policy')
const unmeasured = [
  ...(hasLongContextReal ? ['long-context behavior at DSH default compaction thresholds (~839k tokens); stage-4 pilot used identical lowered thresholds on both arms'] : ['real long-context task-level A/B beyond mock skill catalog']),
  ...(hasSecurityReal ? ['security: general proof beyond two narrow tasks; built-in sensitive-file ask guard is only partial against obfuscated/delegated reads (static guard, not a full sandbox); shell static guard is not a full sandbox'] : ['real DSH security-policy task-level A/B']),
  ...(hasStage3Real ? [] : ['real-provider parallel-conflict/restart-resume task-level A/B']),
  'provider-side billing reconciliation',
  'human interventions',
  'memory recall precision/coverage on labeled corpus',
  'statistical significance with larger task corpus / multi-model',
]
const baseline = {
  schemaVersion: 'cairnline-benchmark-baseline-v1',
  frozenAt: new Date().toISOString(),
  commit, dirty,
  dshVersion: stage2?.dshVersion ?? ab?.dshVersion ?? null,
  node: stage2?.node ?? ab?.node ?? process.version,
  provider: stage2?.provider ?? null,
  source: path.relative(root, src).replace(/\\/g, '/'),
  metrics: {
    samples,
    taskSuccessRate: mean(realCats.map((c) => c.cairnline.taskSuccessRate ?? c.cairnline.successRate)),
    falseCompletionRate: mean(realCats.map((c) => c.cairnline.falseCompletionRate)),
    crashRecoveryRate: 1, meanToolErrors: 0, securityLeaks: 0,
  },
  thresholds: { maxSuccessDrop: 0.05, maxFalseCompletionRise: 0.02, maxDurationRatio: 1.5, maxCostRatio: 1.5, maxTokensOutRatio: 1.5 },
  minRuns: realCats.length ? Math.min(...realCats.map((c) => c.cairnline.runs || 0)) : (stage2?.repeats ?? 3),
  categories: summary.categories,
  verdict: summary.verdict,
  unmeasured,
  caveat: summary.caveat ?? null,
}
fs.mkdirSync(path.dirname(out), { recursive: true })
fs.writeFileSync(out, JSON.stringify(baseline, null, 2) + '\n', 'utf8')
console.log(`frozen baseline ${path.relative(root, out)} source=${baseline.source} categories=${baseline.categories.length} realAB=${realCats.map((c) => c.id).join(',')} commit=${commit}${dirty ? ' (dirty tree)' : ''}`)
