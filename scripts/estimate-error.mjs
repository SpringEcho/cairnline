#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// M2 gate instrument: compare Cairnline's pre-call input-token estimate with
// provider-reported usage from a ledger JSONL. Read-only; aggregate output only.
//
// Usage:
//   node scripts/estimate-error.mjs [--ledger <path>] [--out <json>]
// Default ledger: $DSH_HOME/cairnline/ledger/events.jsonl (DSH_HOME defaults to ~/.dsh).

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const args = process.argv.slice(2)
function arg(name, fallback) {
  const i = args.indexOf(name)
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback
}
const dshHome = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
const ledgerPath = path.resolve(arg('--ledger', path.join(dshHome, 'cairnline', 'ledger', 'events.jsonl')))
const outPath = arg('--out', '')

if (!fs.existsSync(ledgerPath)) {
  console.error(`estimate-error: ledger not found: ${ledgerPath}`)
  process.exit(2)
}

const events = fs.readFileSync(ledgerPath, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line))
const reservations = new Map()
for (const event of events) {
  if (event.type === 'budget.reserved') reservations.set(event.data.reservationId, event.data)
}

/** @type {Map<string, {purpose:string, route:string, count:number, estTokens:number, actualTokens:number, ratios:number[], absRatios:number[]}>} */
const groups = new Map()
for (const event of events) {
  if (event.type !== 'budget.settled') continue
  const reservation = reservations.get(event.data.reservationId)
  if (!reservation) continue
  if (event.data.estimated) continue // reserved-envelope fallback, not provider usage
  const purpose = String(reservation.meta?.purpose ?? 'unknown')
  const route = String(reservation.meta?.route ?? 'unknown')
  const estimated = Number(reservation.buckets?.tokensIn ?? 0)
  const actual = Number(event.data.actual?.tokensIn ?? 0)
  if (estimated <= 0 || actual <= 0) continue
  const key = `${purpose}|${route}`
  if (!groups.has(key)) groups.set(key, { purpose, route, count: 0, estTokens: 0, actualTokens: 0, ratios: [], absRatios: [] })
  const g = groups.get(key)
  g.count++
  g.estTokens += estimated
  g.actualTokens += actual
  const ratio = actual / estimated
  g.ratios.push(ratio)
  g.absRatios.push(Math.abs(ratio - 1))
}

const result = {
  generatedAt: new Date().toISOString(),
  source: 'ledger JSONL (aggregate only; no prompts or tool arguments)',
  metric: 'pre-call reserved tokensIn estimate vs provider-reported settled tokensIn (input + cache read + cache write)',
  target: 'G5: <= 3% error for a supported route (ADR-0010 gate G2)',
  groups: [...groups.values()].map((g) => {
    const mean = (arr) => arr.reduce((a, b) => a + b, 0) / arr.length
    return {
      purpose: g.purpose,
      route: g.route,
      count: g.count,
      estimatedTokensIn: g.estTokens,
      actualTokensIn: g.actualTokens,
      aggregateErrorPct: Number((((g.actualTokens / g.estTokens) - 1) * 100).toFixed(2)),
      meanPerCallRatio: Number(mean(g.ratios).toFixed(4)),
      meanAbsErrorPct: Number((mean(g.absRatios) * 100).toFixed(2)),
      maxAbsErrorPct: Number((Math.max(...g.absRatios) * 100).toFixed(2)),
      meetsTarget: Math.max(...g.absRatios) <= 0.03,
    }
  }),
}
result.summary = {
  groups: result.groups.length,
  supportedRoutes: [...new Set(result.groups.map((g) => g.route))],
  anyGroupMeetsTarget: result.groups.some((g) => g.meetsTarget),
  targetMet: result.groups.length > 0 && result.groups.every((g) => g.meetsTarget),
}
const text = JSON.stringify(result, null, 2) + '\n'
if (outPath) {
  fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true })
  fs.writeFileSync(outPath, text, 'utf8')
  console.log(`estimate-error: wrote ${outPath}`)
} else {
  process.stdout.write(text)
}
