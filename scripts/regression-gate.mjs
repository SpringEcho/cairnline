#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// CI/CLI wrapper for the M4 regression gate (ADR-0070). Reads baseline/current
// JSON reports ({metrics:{...}} or flat metric objects), applies thresholds,
// prints a machine-readable result and exits non-zero on regression/fail-closed.
import fs from 'node:fs'
import path from 'node:path'
import { evaluateRegressionGate } from '../src/eval/regression-gate.js'
const args = process.argv.slice(2); const arg = (n, d) => { const i = args.indexOf(n); return i >= 0 && args[i + 1] ? args[i + 1] : d }
const baselinePath = arg('--baseline', null); const currentPath = arg('--current', null); if (!baselinePath || !currentPath) { console.error('Usage: node scripts/regression-gate.mjs --baseline <json> --current <json> [--thresholds <json>] [--min-samples <n>]'); process.exit(2) }
const load = (p) => { const raw = JSON.parse(fs.readFileSync(path.resolve(p), 'utf8')); return raw.metrics && typeof raw.metrics === 'object' ? raw.metrics : raw }
let thresholds = {}; const th = arg('--thresholds', null); if (th) thresholds = JSON.parse(fs.existsSync(th) ? fs.readFileSync(th, 'utf8') : th)
const minSamples = arg('--min-samples', null); const result = evaluateRegressionGate({ baseline: load(baselinePath), current: load(currentPath), thresholds, minSamples: minSamples === null ? null : Number(minSamples) })
console.log(JSON.stringify(result, null, 2)); if (!result.pass) process.exit(1)
