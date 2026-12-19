#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Human-only budget recovery CLI for Cairnline.
// The running DSH process keeps ledger state in memory: stop DSH (or unload the
// Cairnline plugin) before changing limits, then start DSH again. The change is
// appended to the JSONL event log as budget.limit_changed and is auditable.

import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { JsonlLog } from '../src/core/jsonl-log.js'
import { BudgetLedger } from '../src/budget/ledger.js'
import { defaultConfig } from '../src/config.js'

function usage() {
  return [
    'Usage:',
    '  node scripts/budget-admin.mjs list',
    '  node scripts/budget-admin.mjs status --session <id> [--aux]',
    '  node scripts/budget-admin.mjs raise --session <id> [--aux] --tokens-in <n> [--tokens-out <n>] [--tool-calls <n>] [--cost-micros <n>] [--reason <text>]',
    '  node scripts/budget-admin.mjs raise --account <full-account-id> --tokens-in <n> ...',
    '  (--data-dir <dir> overrides the default ~/.dsh/cairnline)',
    '',
    'Stop DSH web (or unload Cairnline) first: a live process holds the ledger in memory and will not see this change until reload.',
  ].join('\n')
}

function parse(argv) {
  const out = { _: [], tokensIn: undefined, tokensOut: undefined, toolCalls: undefined, costMicros: undefined, wallMs: undefined }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (!arg.startsWith('--')) { out._.push(arg); continue }
    const key = arg.slice(2)
    if (key === 'aux' || key === 'help') { out[key] = true; continue }
    const value = argv[++i]
    if (value === undefined) throw new Error('missing value for --' + key)
    out[key] = value
  }
  return out
}

const int = (name, value) => {
  if (value === undefined) return undefined
  if (!/^\d+$/.test(value)) throw new Error('--' + name + ' must be a non-negative integer')
  const n = Number(value)
  if (!Number.isSafeInteger(n)) throw new Error('--' + name + ' is too large')
  return n
}

function main() {
  const args = parse(process.argv.slice(2))
  const command = args._[0]
  if (!command || args.help) { console.log(usage()); return command ? 0 : 2 }
  const home = os.homedir()
  const dshHome = process.env.DSH_HOME || path.join(home, '.dsh')
  const dataDir = path.resolve(args['data-dir'] || defaultConfig().dataDir || path.join(dshHome, 'cairnline'))
  const logPath = path.join(dataDir, 'ledger', 'events.jsonl')
  const ledger = new BudgetLedger({ log: new JsonlLog(logPath), defaultLimits: defaultConfig().budget.defaultLimit })
  const account = args.account || (args.session ? 'session:' + args.session.replace(/^session:/, '') + (args.aux ? ':aux' : '') : undefined)
  const fmt = (s) => [
    s.accountId,
    '  tokensIn  settled=' + s.settled.tokensIn + ' reserved=' + s.reserved.tokensIn + ' limit=' + (s.limits.tokensIn ?? 'unlimited') + ' remaining=' + (s.remaining.tokensIn ?? 'unlimited'),
    '  tokensOut settled=' + s.settled.tokensOut + ' reserved=' + s.reserved.tokensOut + ' limit=' + (s.limits.tokensOut ?? 'unlimited') + ' remaining=' + (s.remaining.tokensOut ?? 'unlimited'),
    '  toolCalls settled=' + s.settled.toolCalls + ' limit=' + (s.limits.toolCalls ?? 'unlimited') + ' costMicros=' + s.settled.costMicros + '/' + (s.limits.costMicros ?? 'unlimited'),
    '  pressure=' + (s.pressure * 100).toFixed(1) + '% soft=' + s.softExceeded + ' hard=' + s.hardExceeded,
  ].join('\n')
  if (command === 'list') {
    for (const id of ledger.accounts.keys()) console.log(fmt(ledger.status(id)))
    return 0
  }
  if (!account) throw new Error('pass --session <id> or --account <id>')
  if (command === 'status') {
    if (!ledger.hasAccount(account)) throw new Error('account not found: ' + account)
    console.log(fmt(ledger.status(account)))
    return 0
  }
  if (command === 'raise') {
    if (!ledger.hasAccount(account)) throw new Error('account not found: ' + account)
    const current = ledger.accounts.get(account).limits
    const next = { ...current }
    for (const [opt, key] of [['tokens-in', 'tokensIn'], ['tokens-out', 'tokensOut'], ['tool-calls', 'toolCalls'], ['cost-micros', 'costMicros'], ['wall-ms', 'wallMs']]) {
      const value = int(opt, args[opt])
      if (value !== undefined) next[key] = value
    }
    if (JSON.stringify(next) === JSON.stringify(current)) throw new Error('no limit changes supplied')
    for (const key of ['tokensIn', 'tokensOut', 'toolCalls', 'costMicros']) {
      if (next[key] !== undefined && next[key] < ledger.status(account).settled[key]) throw new Error(key + ' limit ' + next[key] + ' is below already settled usage ' + ledger.status(account).settled[key])
    }
    const status = ledger.setLimits(account, next, { reason: args.reason || 'operator recovery via budget-admin', actor: 'operator' })
    console.log('updated ' + account + '\n' + fmt(status))
    return 0
  }
  throw new Error('unknown command: ' + command)
}

try {
  process.exitCode = main()
} catch (error) {
  console.error('budget-admin: ' + (error?.message ?? String(error)))
  console.error(usage())
  process.exitCode = 1
}
