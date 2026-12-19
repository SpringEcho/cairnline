#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Run the M1 deterministic eval suite and write JSON + Markdown reports.
// Usage: node scripts/eval.mjs [--suite evals/suites/m1-core.mjs] [--out evals/reports]

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { runSuite, renderMarkdown } from '../src/eval/harness.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const getArg = (flag, fallback) => {
  const i = args.indexOf(flag)
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback
}
const suitePath = path.resolve(root, getArg('--suite', 'evals/suites/m1-core.mjs'))
const outDir = path.resolve(root, getArg('--out', 'evals/reports'))
const suite = (await import(pathToFileURL(suitePath).href)).default
const report = await runSuite(suite)
fs.mkdirSync(outDir, { recursive: true })
const base = path.basename(suitePath).replace(/\.mjs$/, '')
fs.writeFileSync(path.join(outDir, `${base}.json`), JSON.stringify(report, null, 2) + '\n', 'utf8')
fs.writeFileSync(path.join(outDir, `${base}.md`), renderMarkdown(report), 'utf8')
console.log(renderMarkdown(report))
console.log(`\nWrote ${path.relative(root, path.join(outDir, `${base}.json`))} and .md`)
process.exit(report.summary.failed === 0 ? 0 : 1)
