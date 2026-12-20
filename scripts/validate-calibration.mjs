#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// M2 gate G2 evidence: replay a Cairnline ledger chronologically and evaluate
// the adaptive calibration in strict online (out-of-sample) order: predict
// each call with the factor known so far, then observe its provider usage.
// Read-only; aggregate output only (no prompts or tool arguments).
//
// Usage: node scripts/validate-calibration.mjs [--ledger <path>] [--out <json>]

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { AdaptiveCalibration } from '../src/context/calibration.js'

const args = process.argv.slice(2)
function arg(name, fallback) {
  const i = args.indexOf(name)
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback
}
const dshHome = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
const ledgerPath = path.resolve(arg('--ledger', path.join(dshHome, 'cairnline', 'ledger', 'events.jsonl')))
const outPath = arg('--out', '')
if (!fs.existsSync(ledgerPath)) {
  console.error(`validate-calibration: ledger not found: ${ledgerPath}`)
  process.exit(2)
}

const events = fs.readFileSync(ledgerPath, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line))
const reservations = new Map()
for (const event of events) if (event.type === 'budget.reserved') reservations.set(event.data.reservationId, event.data)

/** @type {Map<string, {purpose:string, route:string, samples:Array<{time:number, estimated:number, actual:number}>}>} */
const groups = new Map()
for (const event of events) {
  if (event.type !== 'budget.settled' || event.data.estimated) continue
  const reservation = reservations.get(event.data.reservationId)
  if (!reservation?.meta) continue
  const estimated = Number(reservation.buckets?.tokensIn ?? 0)
  const actual = Number(event.data.actual?.tokensIn ?? 0)
  if (estimated <= 0 || actual <= 0) continue
  const purpose = String(reservation.meta.purpose ?? 'unknown')
  const route = String(reservation.meta.route ?? 'unknown')
  const key = `${purpose}|${route}`
  if (!groups.has(key)) groups.set(key, { purpose, route, samples: [] })
  groups.get(key).samples.push({ time: event.time, estimated, actual })
}

const WINDOW = 40
const MIN_SAMPLES = 3
const results = []
for (const [key, group] of groups) {
  const samples = group.samples.sort((a, b) => a.time - b.time)
  const calibration = new AdaptiveCalibration({ window: WINDOW, minSamples: MIN_SAMPLES, clampMin: 0.5, clampMax: 2.0 })
  const rawErrors = []
  const calibratedErrors = []
  let warmup = 0
  for (const sample of samples) {
    const factor = calibration.factor(group.route, group.purpose)
    const calibratedEstimate = Math.round(sample.estimated * factor)
    const rawError = Math.abs(sample.estimated - sample.actual) / sample.actual
    const calibratedError = Math.abs(calibratedEstimate - sample.actual) / sample.actual
    rawErrors.push(rawError)
    // Only count predictions made after the warm-up window, i.e. once the
    // calibration is allowed to act instead of falling back to factor 1.
    if (warmup >= MIN_SAMPLES) calibratedErrors.push(calibratedError)
    calibration.observe(group.route, group.purpose, sample.estimated, sample.actual)
    warmup++
  }
  const pct = (value) => Number((value * 100).toFixed(2))
  const mean = (values) => values.length ? values.reduce((a, b) => a + b, 0) / values.length : null
  const evaluated = calibratedErrors.length > 0
  const calibratedMae = evaluated ? mean(calibratedErrors) : null
  const calibratedMax = evaluated ? Math.max(...calibratedErrors) : null
  results.push({
    purpose: group.purpose,
    route: group.route,
    samples: samples.length,
    warmupExcluded: MIN_SAMPLES,
    evaluatedSamples: calibratedErrors.length,
    rawMeanAbsErrorPct: pct(mean(rawErrors)),
    rawMaxAbsErrorPct: pct(Math.max(...rawErrors)),
    calibratedMeanAbsErrorPct: evaluated ? pct(calibratedMae) : null,
    calibratedMaxAbsErrorPct: evaluated ? pct(calibratedMax) : null,
    finalFactor: Number(calibration.factor(group.route, group.purpose).toFixed(4)),
    meetsMeanTarget: evaluated ? calibratedMae <= 0.03 : null,
    meetsMaxTarget: evaluated ? calibratedMax <= 0.03 : null,
  })
}

const report = {
  generatedAt: new Date().toISOString(),
  method: 'strict online replay: predict with rolling median of past actual/estimate ratios, then observe provider usage (window 40, minSamples 3, clamp 0.5..2.0)',
  target: 'G5/G2: mean absolute error <= 3% on a supported route (and max per-call error as a secondary diagnostic)',
  groups: results,
  summary: {
    evaluatedGroups: results.filter((g) => g.evaluatedSamples > 0).length,
    meanTargetMet: results.filter((g) => g.evaluatedSamples > 0).every((g) => g.meetsMeanTarget),
    maxTargetMet: results.filter((g) => g.evaluatedSamples > 0).every((g) => g.meetsMaxTarget),
    note: 'Groups with fewer than minSamples+1 observations are reported but not evaluated; session-title noise is expected.',
  },
}
const text = JSON.stringify(report, null, 2) + '\n'
if (outPath) {
  fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true })
  fs.writeFileSync(outPath, text, 'utf8')
  console.log(`validate-calibration: wrote ${outPath}`)
} else {
  process.stdout.write(text)
}
for (const g of results) {
  console.log(`${g.purpose} | ${g.route}: n=${g.samples} eval=${g.evaluatedSamples} rawMAE=${g.rawMeanAbsErrorPct}% -> calMAE=${g.calibratedMeanAbsErrorPct}% calMax=${g.calibratedMaxAbsErrorPct}% finalFactor=${g.finalFactor} meanTarget=${g.meetsMeanTarget} maxTarget=${g.meetsMaxTarget}`)
}
