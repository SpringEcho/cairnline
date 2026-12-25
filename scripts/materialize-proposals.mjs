#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// ADR-0085: human-triggered materialization of accepted proposals into staged
// draft files. Never auto-applies: `applied` stays false and no live
// policy/skill/eval suite is modified.
// Usage: node scripts/materialize-proposals.mjs --data-dir <dir> [--out <dir>]
//        node scripts/materialize-proposals.mjs --file <proposals.json> --out <dir>
import fs from 'node:fs'
import path from 'node:path'
import { ProposalPipeline } from '../src/learning/proposals.js'
import { materializeAccepted } from '../src/learning/proposal-materializer.js'

const USAGE = 'Usage: node scripts/materialize-proposals.mjs --data-dir <cairnline-data-dir> [--out <dir>] [--file <proposals.json>]\n' +
  '  --data-dir <dir>  reads <dir>/learning/proposals.json, defaults --out to <dir>/materialized\n' +
  '  --file <path>     explicit proposals.json (defaults to <data-dir>/learning/proposals.json)\n' +
  '  --out <dir>       output staging directory (never a live policy/skill/evals directory)'

function parseArgs(argv) {
  const args = {}
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]
    if (token === '--data-dir') args.dataDir = argv[++i]
    else if (token === '--file') args.file = argv[++i]
    else if (token === '--out') args.out = argv[++i]
    else if (token === '--help' || token === '-h') args.help = true
    else throw new Error(`unknown argument: ${token}`)
  }
  return args
}

let args
try { args = parseArgs(process.argv.slice(2)) } catch (error) { console.error(error.message); console.error(USAGE); process.exit(1) }
if (args.help) { console.log(USAGE); process.exit(0) }
if (!args.dataDir && !args.file) { console.error('missing --data-dir or --file'); console.error(USAGE); process.exit(1) }
if (args.file && !args.out && !args.dataDir) { console.error('--out is required together with --file'); console.error(USAGE); process.exit(1) }
const dataDir = args.dataDir ? path.resolve(args.dataDir) : null
const file = args.file ? path.resolve(args.file) : path.join(dataDir, 'learning', 'proposals.json')
const outDir = args.out ? path.resolve(args.out) : path.join(dataDir, 'materialized')

if (!fs.existsSync(file)) {
  console.log(`No proposals file at ${file}; nothing to materialize.`)
  process.exit(0)
}
let pipeline
try { pipeline = new ProposalPipeline({ file }) } catch (error) { console.error(`Cannot read proposals: ${error.message}`); process.exit(1) }
let result
try { result = materializeAccepted(pipeline, { outDir }) } catch (error) { console.error(`Materialization failed: ${error.message}`); process.exit(1) }

for (const item of result.items) {
  const dir = item.action === 'already-materialized' ? (item.outDir ?? result.outDir) : result.outDir
  const target = item.path ? path.join(dir, item.path) : '(no file)'
  let line = `${item.action.padEnd(20)} ${String(item.kind ?? '?').padEnd(18)} ${item.id} -> ${target}`
  if (item.action === 'conflict') line += ` (kept existing file; expected sha256 ${item.expectedSha256}, found ${item.existingSha256})`
  console.log(line)
}
const { counts, skipped } = result
console.log(`Summary: materialized=${counts.materialized} already=${counts.alreadyMaterialized} present=${counts.present} conflict=${counts.conflict} unsupported=${counts.unsupportedKind} unsafeId=${counts.unsafeId} skippedPending=${skipped.pending} skippedRejected=${skipped.rejected} skippedOther=${skipped.other}`)
console.log(`Out: ${result.outDir}. Proposals keep applied=false; nothing was auto-applied to live policy/skill/eval suites.`)
if (counts.conflict || counts.unsupportedKind || counts.unsafeId) process.exit(1)
