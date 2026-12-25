#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// M2 basic dashboard CLI (ADR-0030) with the ADR-0085 human review entry.
// Usage: node scripts/dashboard.mjs --data-dir <dir> [--host 127.0.0.1] [--port 4310]
// Reads <data-dir>/learning/proposals.json and <data-dir>/memory/records.json
// when present, so pending proposals and pending_review memory can be reviewed
// in the browser. Review writes need the per-run token rendered into the page.
import fs from 'node:fs'
import path from 'node:path'
import { MissionRuntime } from '../src/mission/runtime.js'
import { BudgetLedger } from '../src/budget/ledger.js'
import { JsonlLog } from '../src/core/jsonl-log.js'
import { createDashboardServer } from '../src/ui/dashboard.js'
import { MergeQueue } from '../src/mission/worktree.js'
import { ProposalPipeline } from '../src/learning/proposals.js'
import { MemoryService } from '../src/memory/memory-service.js'

function parseArgs(argv) {
  const args = {}
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]
    if (token === '--data-dir') args.dataDir = argv[++i]
    else if (token === '--host') args.host = argv[++i]
    else if (token === '--port') args.port = Number(argv[++i])
    else if (token === '--merge-queue-file') args.mergeQueueFile = argv[++i]
    else if (token === '--repo-dir') args.repoDir = argv[++i]
    else if (token === '--worktree-dir') args.worktreeDir = argv[++i]
    else if (token === '--target-branch') args.targetBranch = argv[++i]
    else if (token === '--help' || token === '-h') args.help = true
    else throw new Error(`unknown argument: ${token}`)
  }
  return args
}

const args = parseArgs(process.argv.slice(2))
if (args.help || !args.dataDir) {
  console.error('Usage: node scripts/dashboard.mjs --data-dir <cairnline-data-dir> [--host 127.0.0.1] [--port 4310] [--merge-queue-file <queue.json> --repo-dir <git-repo> --worktree-dir <dir> --target-branch <branch>]')
  process.exit(args.help ? 0 : 1)
}
const dataDir = path.resolve(args.dataDir)
const missionFile = path.join(dataDir, 'mission', 'events.jsonl')
const runtime = new MissionRuntime({ file: missionFile })
let ledger = null
const ledgerFile = path.join(dataDir, 'ledger', 'events.jsonl')
if (fs.existsSync(ledgerFile)) ledger = new BudgetLedger({ log: new JsonlLog(ledgerFile) })
const queueFile = args.mergeQueueFile ? path.resolve(args.mergeQueueFile) : path.join(dataDir, 'merge-queue.json')
const mergeQueue = new MergeQueue({ repoDir: path.resolve(args.repoDir ?? dataDir), targetBranch: args.targetBranch ?? 'cairnline/integration', baseRef: 'HEAD', worktreeDir: path.resolve(args.worktreeDir ?? path.join(dataDir, 'worktrees')), queueFile })
// ADR-0085: optional review backends; a missing or unreadable store degrades to
// an empty, form-less section instead of failing the whole dashboard.
const proposalsFile = path.join(dataDir, 'learning', 'proposals.json')
let proposals = null
if (fs.existsSync(proposalsFile)) { try { proposals = new ProposalPipeline({ file: proposalsFile }) } catch (error) { console.error(`proposals unavailable: ${error.message}`) } }
const memoryFile = path.join(dataDir, 'memory', 'records.json')
let memory = null
if (fs.existsSync(memoryFile)) { try { memory = new MemoryService({ file: memoryFile, auditFile: path.join(dataDir, 'memory', 'audit.jsonl') }) } catch (error) { console.error(`memory unavailable: ${error.message}`) } }
const dashboard = await createDashboardServer({ runtime, ledger, mergeQueue, proposals, memory, host: args.host ?? '127.0.0.1', port: Number.isFinite(args.port) ? args.port : 4310 })
console.log(`Cairnline dashboard: ${dashboard.url} (mission view read-only; human review enabled; data-dir=${dataDir}; proposals=${proposals ? 'attached' : 'none'}; memory=${memory ? 'attached' : 'none'})`)
const shutdown = async () => { await dashboard.close(); process.exit(0) }
process.on('SIGINT', shutdown); process.on('SIGTERM', shutdown)
