#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// M2 basic read-only dashboard CLI (ADR-0030).
// Usage: node scripts/dashboard.mjs --data-dir <dir> [--host 127.0.0.1] [--port 4310]
import fs from 'node:fs'
import path from 'node:path'
import { MissionRuntime } from '../src/mission/runtime.js'
import { BudgetLedger } from '../src/budget/ledger.js'
import { JsonlLog } from '../src/core/jsonl-log.js'
import { createDashboardServer } from '../src/ui/dashboard.js'

function parseArgs(argv) {
  const args = {}
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]
    if (token === '--data-dir') args.dataDir = argv[++i]
    else if (token === '--host') args.host = argv[++i]
    else if (token === '--port') args.port = Number(argv[++i])
    else if (token === '--help' || token === '-h') args.help = true
    else throw new Error(`unknown argument: ${token}`)
  }
  return args
}

const args = parseArgs(process.argv.slice(2))
if (args.help || !args.dataDir) {
  console.error('Usage: node scripts/dashboard.mjs --data-dir <cairnline-data-dir> [--host 127.0.0.1] [--port 4310]')
  process.exit(args.help ? 0 : 1)
}
const dataDir = path.resolve(args.dataDir)
const missionFile = path.join(dataDir, 'mission', 'events.jsonl')
const runtime = new MissionRuntime({ file: missionFile })
let ledger = null
const ledgerFile = path.join(dataDir, 'ledger', 'events.jsonl')
if (fs.existsSync(ledgerFile)) ledger = new BudgetLedger({ log: new JsonlLog(ledgerFile) })
const dashboard = await createDashboardServer({ runtime, ledger, host: args.host ?? '127.0.0.1', port: Number.isFinite(args.port) ? args.port : 4310 })
console.log(`Cairnline dashboard: ${dashboard.url} (read-only; data-dir=${dataDir})`)
const shutdown = async () => { await dashboard.close(); process.exit(0) }
process.on('SIGINT', shutdown); process.on('SIGTERM', shutdown)
