#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// G4a: price the real G3 A/B token totals with the configured official
// DeepSeek price table (CNY per 1M tokens, Beijing peak/off-peak schedule).
// Read-only with respect to provider usage; only writes a local report.
//
// Usage: node scripts/cost-report.mjs [--input evals/reports/g3-real-ab.json] [--out evals/reports/g3-cost.json] [--at <ISO>]

import fs from 'node:fs'
import path from 'node:path'
import { PriceTable } from '../src/budget/pricing.js'
import { officialPriceRoutes, officialPricingMeta } from '../src/config.js'

const args = process.argv.slice(2)
function arg(name, fallback) {
  const i = args.indexOf(name)
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback
}
const input = path.resolve(arg('--input', 'evals/reports/g3-real-ab.json'))
const out = path.resolve(arg('--out', 'evals/reports/g3-cost.json'))
if (!fs.existsSync(input)) {
  console.error(`cost-report: input report not found: ${input}`)
  process.exit(2)
}
const report = JSON.parse(fs.readFileSync(input, 'utf8'))
const at = arg('--at', report.generatedAt || new Date().toISOString())
const atMs = Date.parse(at)
if (!Number.isFinite(atMs)) throw new Error(`cost-report: invalid at timestamp: ${at}`)
const meta = officialPricingMeta()
const table = new PriceTable(officialPriceRoutes(), meta)
const route = 'deepseek-official/deepseek-flash'

const rows = []
for (const [fixture, data] of Object.entries(report.fixtures ?? {})) {
  for (const variant of ['vanilla', 'cairnline']) {
    const v = data?.[variant]
    if (!v?.proxyTotals) continue
    const totals = v.proxyTotals
    const usage = {
      inputTokens: Number(totals.cache_miss_tokens ?? totals.prompt_tokens ?? 0),
      cacheReadTokens: Number(totals.cache_hit_tokens ?? 0),
      cacheWriteTokens: 0,
      outputTokens: Number(totals.completion_tokens ?? 0),
    }
    const priced = table.priceUsage(route, usage, { at: atMs })
    rows.push({
      fixture, variant,
      usage: { inputTokens: usage.inputTokens, cacheReadTokens: usage.cacheReadTokens, outputTokens: usage.outputTokens },
      schedule: priced.schedule,
      currency: priced.currency,
      costMicros: priced.costMicros,
      costCurrencyUnits: Number((priced.costMicros / 1e6).toFixed(9)),
    })
  }
}
const total = rows.reduce((acc, row) => {
  acc.micros += row.costMicros
  return acc
}, { micros: 0 })
const byVariant = {}
for (const variant of ['vanilla', 'cairnline']) {
  byVariant[variant] = rows.filter((r) => r.variant === variant).reduce((a, r) => a + r.costMicros, 0)
}
const result = {
  generatedAt: new Date().toISOString(),
  sourceTokens: path.relative(process.cwd(), input).replaceAll('\\', '/'),
  pricing: {
    ...meta,
    route,
    unit: 'currency units per 1M tokens; costMicros = micro-CNY (CNY * 1e6)',
    selectedAt: at,
    selectedSchedule: rows[0]?.schedule ?? null,
    note: 'At the report timestamp (Sunday Asia/Shanghai) the official off-peak schedule applies. Official Chinese public holidays are configurable via budget.pricing.holidays. Provider invoices may include discounts/taxes; this is a list-price calculation from captured token usage.',
  },
  rows,
  totals: {
    currency: 'CNY',
    costMicros: total.micros,
    costCny: Number((total.micros / 1e6).toFixed(9)),
    byVariant: { vanillaMicros: byVariant.vanilla, cairnlineMicros: byVariant.cairnline },
  },
}
fs.mkdirSync(path.dirname(out), { recursive: true })
fs.writeFileSync(out, JSON.stringify(result, null, 2) + '\n', 'utf8')

const md = [
  '# G3 formal-run cost report (official DeepSeek list price)',
  '',
  `- source token report: \`${result.sourceTokens}\` (generated ${report.generatedAt})`,
  `- price source: ${meta.source} (effective ${meta.effectiveFrom}; CNY per 1M tokens)`,
  `- schedule selected at ${at}: **${result.pricing.selectedSchedule}** (Beijing time; weekends are off-peak)`,
  `- route: \`${route}\`; unit: 1 CNY = 1,000,000 micro-CNY.`,
  '',
  '| Fixture | Variant | Cache-miss input | Cache-hit input | Output | Schedule | Cost (CNY) | Cost (micro-CNY) |',
  '|---|---|---:|---:|---:|---|---:|---:|',
  ...rows.map((r) => `| ${r.fixture} | ${r.variant} | ${r.usage.inputTokens} | ${r.usage.cacheReadTokens} | ${r.usage.outputTokens} | ${r.schedule} | ¥${r.costCurrencyUnits.toFixed(6)} | ${r.costMicros} |`),
  '',
  `**Total formal G3 run cost: ¥${result.totals.costCny.toFixed(6)} CNY (${result.totals.costMicros} micro-CNY)**; vanilla ¥${(byVariant.vanilla / 1e6).toFixed(6)}, Cairnline ¥${(byVariant.cairnline / 1e6).toFixed(6)}.`,
  '',
  '> List-price calculation from captured token usage in the formal two-fixture G3 report; excludes preliminary tuning/trial runs. Provider invoices may include discounts/taxes. Official Chinese public holidays are not hard-coded; pass them via `budget.pricing.holidays`.',
  '',
].join('\n')
fs.writeFileSync(out.replace(/\.json$/i, '.md'), md, 'utf8')
console.log(`cost-report: wrote ${out} and ${out.replace(/\.json$/i, '.md')}`)
for (const r of rows) console.log(`${r.fixture}/${r.variant}: ${r.usage.inputTokens} miss + ${r.usage.cacheReadTokens} hit + ${r.usage.outputTokens} out @ ${r.schedule} = ¥${r.costCurrencyUnits.toFixed(6)} (${r.costMicros} micro-CNY)`)
console.log(`total: ¥${result.totals.costCny.toFixed(6)} CNY`)
