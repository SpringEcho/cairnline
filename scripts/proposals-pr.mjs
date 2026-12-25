#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// ADR-0088: human-triggered accepted proposals -> local git branches + patches
// + PR bodies inside an isolated staging repository. Never auto-applies
// (applied stays false), never pushes, never touches the network or live
// policy/skill/eval directories, and never modifies the Cairnline main repo.
//
// Usage:
//   node scripts/proposals-pr.mjs --data-dir <dir> [--out <dir>] [--json]
//   node scripts/proposals-pr.mjs --file <proposals.json> --out <dir> [--json]
//   node scripts/proposals-pr.mjs --help
import fs from 'node:fs'
import path from 'node:path'
import { ProposalPipeline } from '../src/learning/proposals.js'
import { createProposalChangeset, CHANGESET_SCHEMA } from '../src/learning/proposal-changeset.js'

const USAGE = [
  'Usage: node scripts/proposals-pr.mjs --data-dir <cairnline-data-dir> [--out <dir>] [--json]',
  '       node scripts/proposals-pr.mjs --file <proposals.json> --out <dir> [--json]',
  '  --data-dir <dir>  reads <dir>/learning/proposals.json, defaults --out to <dir>/proposal-changesets',
  '  --file <path>     explicit proposals.json (defaults to <data-dir>/learning/proposals.json when --data-dir is given)',
  '  --out <dir>       isolated staging directory (default <data-dir>/proposal-changesets); must be outside any git work tree',
  '  --ids <a,b>       only stage these accepted proposal ids (optional, repeatable)',
  '  --branch-prefix <p>  branch prefix, default cairnline/proposal (branch = <p>/<id>)',
  '  --json            accepted for clarity; output is always JSON',
  '  --help, -h        show this help',
  '',
  'Exit codes: 0 = ok (including nothing accepted / no proposals file); 1 = usage error, corrupt store, or any conflict/error item.',
  'The tool never pushes: it only creates a local staging repo at <out>/repo, branches, patches and PR bodies.',
].join('\n')

function parseArgs(argv) {
  const args = { ids: [], json: false }
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]
    const value = () => {
      const v = argv[++i]
      if (v === undefined || v.startsWith('--')) throw new Error(`missing value for ${token}`)
      return v
    }
    if (token === '--data-dir') args.dataDir = value()
    else if (token === '--file') args.file = value()
    else if (token === '--out') args.out = value()
    else if (token === '--ids') args.ids.push(...value().split(',').map((s) => s.trim()).filter(Boolean))
    else if (token === '--branch-prefix') args.branchPrefix = value()
    else if (token === '--json') args.json = true
    else if (token === '--help' || token === '-h') args.help = true
    else throw new Error(`unknown argument: ${token}`)
  }
  return args
}

function emit(value, exitCode) {
  process.stdout.write(JSON.stringify(value, null, 2) + '\n')
  process.exitCode = exitCode
}
function errorPayload(error, extra = {}) {
  return { ok: false, applied: false, pushed: false, error: { code: error?.code ?? 'CHANGESET_CLI_ERROR', message: String(error?.message ?? error) }, ...extra }
}

function run() {
  let args
  try { args = parseArgs(process.argv.slice(2)) } catch (error) { console.error(error.message); console.error(USAGE); return 1 }
  if (args.help) { console.log(USAGE); return 0 }
  if (!args.dataDir && !args.file) { console.error('missing --data-dir or --file'); console.error(USAGE); return 1 }
  if (args.file && !args.out && !args.dataDir) { console.error('--out is required together with --file'); console.error(USAGE); return 1 }

  const dataDir = args.dataDir ? path.resolve(args.dataDir) : null
  const file = args.file ? path.resolve(args.file) : path.join(dataDir, 'learning', 'proposals.json')
  const outDir = args.out ? path.resolve(args.out) : path.join(dataDir, 'proposal-changesets')
  const shared = { ...(args.branchPrefix ? { branchPrefix: args.branchPrefix } : {}) }

  if (!fs.existsSync(file)) {
    // Nothing to do: exit 0 and write nothing (not even outDir).
    emit({ ...createProposalChangeset([], { outDir, ...shared }), note: `No proposals file at ${file}; nothing to stage.` }, 0)
    return 0
  }
  let pipeline
  try { pipeline = new ProposalPipeline({ file }) } catch (error) {
    emit(errorPayload(Object.assign(error, { code: error.code ?? 'PROPOSAL_STORE_CORRUPT' })), 1)
    return 1
  }
  let result
  try {
    result = createProposalChangeset(pipeline, { outDir, ...shared, ...(args.ids.length ? { ids: args.ids } : {}) })
  } catch (error) {
    emit(errorPayload(error), 1)
    return 1
  }
  const failed = result.error != null || result.counts.conflict > 0 || result.counts.error > 0 || result.counts.unsupportedKind > 0 || result.counts.unsafeId > 0
  emit({ ...result, schema: result.schema ?? CHANGESET_SCHEMA }, failed ? 1 : 0)
  return failed ? 1 : 0
}

const code = run()
process.exitCode = code
