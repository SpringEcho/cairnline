// SPDX-License-Identifier: MIT
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { BudgetLedger, splitLimits, normalizeLimits } from '../src/budget/ledger.js'
import { PriceTable } from '../src/budget/pricing.js'
import { JsonlLog } from '../src/core/jsonl-log.js'
import { SqliteProjection } from '../src/core/sqlite-projection.js'

test('reserve refuses to exceed a hard cap', () => {
  const ledger = new BudgetLedger({ defaultLimits: { tokensOut: 100 } })
  const first = ledger.reserve('s', { tokensOut: 80 })
  assert.equal(first.ok, true)
  const second = ledger.reserve('s', { tokensOut: 30 })
  assert.equal(second.ok, false)
  assert.equal(second.code, 'BUDGET_EXCEEDED')
  assert.equal(second.bucket, 'tokensOut')
  const status = ledger.status('s')
  assert.equal(status.reserved.tokensOut, 80)
  assert.equal(status.settled.tokensOut, 0)
  assert.equal(status.hardExceeded, false)
  // Filling the cap exactly makes the breaker trip for the next operation.
  assert.equal(ledger.reserve('s', { tokensOut: 20 }).ok, true)
  assert.equal(ledger.status('s').hardExceeded, true)
})

test('settle releases unused reservation and charges actual usage', () => {
  const ledger = new BudgetLedger({ defaultLimits: { tokensOut: 1000, tokensIn: 1000, toolCalls: 10 } })
  const r = ledger.reserve('s', { tokensOut: 600, tokensIn: 300 })
  assert.equal(r.ok, true)
  assert.equal(ledger.status('s').reserved.tokensOut, 600)
  const out = ledger.settle(r.reservationId, { tokensOut: 120, tokensIn: 250 })
  assert.equal(out.ok, true)
  const s = ledger.status('s')
  assert.equal(s.settled.tokensOut, 120)
  assert.equal(s.settled.tokensIn, 250)
  assert.equal(s.reserved.tokensOut, 0)
  assert.equal(s.reserved.tokensIn, 0)
  assert.equal(s.remaining.tokensOut, 880)
  assert.equal(s.remaining.tokensIn, 750)
  // Double settle/release is rejected (a reservation settles at most once).
  assert.equal(ledger.settle(r.reservationId, { tokensOut: 1 }).ok, false)
  assert.equal(ledger.release(r.reservationId).ok, false)
})

test('release frees the whole reservation', () => {
  const ledger = new BudgetLedger({ defaultLimits: { toolCalls: 5 } })
  const r = ledger.reserve('s', { toolCalls: 3 })
  assert.equal(ledger.release(r.reservationId, 'cancelled').ok, true)
  const s = ledger.status('s')
  assert.equal(s.reserved.toolCalls, 0)
  assert.equal(s.remaining.toolCalls, 5)
})

test('direct charges and soft threshold are reflected in status', () => {
  let clock = 1000
  const ledger = new BudgetLedger({ defaultLimits: { toolCalls: 4 }, softRatio: 0.75, now: () => clock })
  ledger.charge('s', { toolCalls: 3 })
  let s = ledger.status('s')
  assert.equal(s.settled.toolCalls, 3)
  assert.equal(s.softExceeded, true)
  assert.equal(s.hardExceeded, false)
  ledger.charge('s', { toolCalls: 1 })
  s = ledger.status('s')
  assert.equal(s.hardExceeded, true)
  assert.deepEqual(s.exceededBuckets, ['toolCalls'])
  clock += 5000
  assert.equal(ledger.status('s').wallMs, 5000)
})

test('cost is priced per route and unknown routes are free but flagged', () => {
  const prices = new PriceTable({
    'p/m': { inputPerMTok: 2, outputPerMTok: 8, cacheReadPerMTok: 0.2 },
  })
  const priced = prices.priceUsage('p/m', { inputTokens: 500_000, outputTokens: 100_000, cacheReadTokens: 1_000_000 })
  // 500k*2 + 100k*8 + 1M*0.2 = 1.0 + 0.8 + 0.2 = $2.00
  assert.equal(priced.costMicros, 2_000_000)
  assert.equal(priced.buckets.tokensIn, 1_500_000)
  assert.equal(priced.buckets.tokensOut, 100_000)
  const unknown = prices.priceUsage('x/y', { inputTokens: 10, outputTokens: 10 })
  assert.equal(unknown.costMicros, 0)
  assert.equal(unknown.priced, false)
  assert.equal(prices.estimateCost('p/m', { tokensIn: 1_000_000, tokensOut: 0 }), 2_000_000)
})

test('reservation cost is derived from the route before checking the cap', () => {
  const ledger = new BudgetLedger({
    defaultLimits: { costMicros: 1_000_000 },
    prices: { 'p/m': { inputPerMTok: 2, outputPerMTok: 40 } },
  })
  const denied = ledger.reserve('s', { tokensIn: 1_000_000, tokensOut: 0 }, { meta: { route: 'p/m' } })
  assert.equal(denied.ok, false)
  assert.equal(denied.bucket, 'costMicros')
  const ok = ledger.reserve('s', { tokensIn: 400_000, tokensOut: 0 }, { meta: { route: 'p/m' } })
  assert.equal(ok.ok, true)
  assert.equal(ok.buckets.costMicros, 800_000)
  assert.equal(ledger.status('s').remaining.costMicros, 200_000)
})

test('ledger state is rebuilt from its JSONL log and mirrored into SQLite', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cairnline-ledger-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const log = new JsonlLog(path.join(dir, 'events.jsonl'))
  const projection = new SqliteProjection(path.join(dir, 'ledger.sqlite'), { log })
  const ledger = new BudgetLedger({ log, projection, defaultLimits: { tokensOut: 500 }, prices: { 'p/m': { outputPerMTok: 1 } } })
  const r = ledger.reserve('s:1', { tokensOut: 200 }, { meta: { route: 'p/m' } })
  ledger.settle(r.reservationId, { tokensOut: 150, costMicros: 150 })
  ledger.setLimits('s:1', { tokensOut: 800 }, { reason: 'more budget' })
  const reopened = new BudgetLedger({ log: new JsonlLog(log.filePath) })
  const s = reopened.status('s:1')
  assert.equal(s.settled.tokensOut, 150)
  assert.equal(s.reserved.tokensOut, 0)
  assert.equal(s.limits.tokensOut, 800)
  assert.equal(projection.query({ type: 'budget.settled' }).length, 1)
  projection.close()
})

test('splitLimits divides a mission total into protected sub-accounts', () => {
  const { execution, evaluation } = splitLimits({ tokensOut: 1000, costMicros: 5, toolCalls: 10 }, { execution: 0.85, evaluation: 0.15 })
  assert.equal(execution.tokensOut, 850)
  assert.equal(evaluation.tokensOut, 150)
  assert.equal(execution.costMicros, 4)
  assert.equal(evaluation.costMicros, 1)
  assert.equal(execution.toolCalls + evaluation.toolCalls, 10)
  assert.throws(() => splitLimits({ tokensOut: 10 }, { execution: 0.9, evaluation: 0.2 }), /sum to 1/)
  assert.deepEqual(normalizeLimits({ tokensIn: -1, tokensOut: 5, nope: 3 }), { tokensOut: 5 })
})

test('auxiliary child account rolls up into the parent session total', () => {
  const ledger = new BudgetLedger({ defaultLimits: { tokensIn: 1000, tokensOut: 1000 } })
  ledger.openAccount('s', { limits: { tokensIn: 1000, tokensOut: 1000 } })
  ledger.openAccount('s:aux', { limits: { tokensIn: 200, tokensOut: 200 }, parentId: 's' })
  const main = ledger.reserve('s', { tokensIn: 600 })
  assert.equal(main.ok, true)
  const aux = ledger.reserve('s:aux', { tokensIn: 150 })
  assert.equal(aux.ok, true)
  let status = ledger.status('s')
  assert.equal(status.reserved.tokensIn, 750)
  assert.equal(status.remaining.tokensIn, 250)
  assert.equal(status.ownReserved.tokensIn, 600)
  assert.deepEqual(status.childAccountIds, ['s:aux'])
  // Aux sub-limit is enforced on the child account itself.
  const overAux = ledger.reserve('s:aux', { tokensIn: 60 })
  assert.equal(overAux.ok, false)
  assert.equal(overAux.scopeAccountId, 's:aux')
  ledger.settle(main.reservationId, { tokensIn: 600 })
  ledger.settle(aux.reservationId, { tokensIn: 150 })
  assert.equal(ledger.status('s').settled.tokensIn, 750)
  assert.equal(ledger.status('s:aux').settled.tokensIn, 150)
  // Combined settled + reserved may not exceed the parent total even when the
  // child still has sub-limit capacity of its own.
  assert.equal(ledger.reserve('s:aux', { tokensIn: 50 }).ok, true)
  const overParent = ledger.reserve('s', { tokensIn: 250 })
  assert.equal(overParent.ok, false)
  assert.equal(overParent.scopeAccountId, 's')
  assert.equal(overParent.bucket, 'tokensIn')
})

test('legacy auxiliary accounts without parentId infer the parent from :aux suffix', () => {
  const ledger = new BudgetLedger({ defaultLimits: { tokensIn: 100 } })
  ledger.openAccount('s', { limits: { tokensIn: 100 } })
  ledger.openAccount('s:aux', { limits: { tokensIn: 100 } }) // parentId null, like pre-M1.1 logs
  assert.equal(ledger.reserve('s', { tokensIn: 80 }).ok, true)
  const denied = ledger.reserve('s:aux', { tokensIn: 30 })
  assert.equal(denied.ok, false)
  assert.equal(denied.scopeAccountId, 's')
  assert.equal(ledger.status('s').reserved.tokensIn, 80)
})
