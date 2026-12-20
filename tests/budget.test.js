// SPDX-License-Identifier: MIT
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { BudgetLedger, splitLimits, normalizeLimits } from '../src/budget/ledger.js'
import { PriceTable } from '../src/budget/pricing.js'
import { missionAccountId, openMissionAccount, openMissionChild, openSessionUnderMission } from '../src/budget/mission.js'
import { officialPriceRoutes, officialPricingMeta } from '../src/config.js'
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

test('official DeepSeek price schedule prices cache hit/miss and output by Beijing peak/off-peak', () => {
  const table = new PriceTable(officialPriceRoutes(), officialPricingMeta())
  const peak = Date.parse('2026-12-21T02:00:00Z') // Monday 10:00 Asia/Shanghai
  const noonBoundary = Date.parse('2026-12-21T04:00:00Z') // Monday 12:00 -> off-peak
  const afternoonPeak = Date.parse('2026-12-21T06:00:00Z') // Monday 14:00 -> peak
  const sunday = Date.parse('2026-12-20T04:00:00Z') // Sunday 12:00 -> off-peak
  const usage = { inputTokens: 1_000_000, cacheReadTokens: 2_000_000, outputTokens: 500_000 }
  const p = table.priceUsage('deepseek-official/deepseek-flash', usage, { at: peak })
  assert.equal(p.currency, 'CNY')
  assert.equal(p.schedule, 'peak')
  assert.equal(p.isPeak, true)
  assert.equal(p.costMicros, 6_080_000) // 2 + 0.08 + 4 CNY
  assert.equal(p.buckets.tokensIn, 3_000_000)
  const off = table.priceUsage('deepseek-official/deepseek-flash', usage, { at: sunday })
  assert.equal(off.schedule, 'offPeak')
  assert.equal(off.isPeak, false)
  assert.equal(off.costMicros, 3_040_000) // 1 + 0.04 + 2 CNY
  assert.equal(table.priceUsage('deepseek-official/deepseek-flash', usage, { at: noonBoundary }).schedule, 'offPeak')
  assert.equal(table.priceUsage('deepseek-official/deepseek-flash', usage, { at: afternoonPeak }).schedule, 'peak')
  // Reservation estimates use the selected period's uncached input price.
  assert.equal(table.estimateCost('deepseek-official/deepseek-flash', { tokensIn: 1_000_000, tokensOut: 0 }, { at: peak }), 2_000_000)
  assert.equal(table.estimateCost('deepseek-official/deepseek-flash', { tokensIn: 1_000_000, tokensOut: 0 }, { at: sunday }), 1_000_000)
  // Official Chinese public holidays are configurable; a holiday weekday is off-peak.
  const holidayTable = new PriceTable(officialPriceRoutes(), { ...officialPricingMeta(), holidays: ['2026-12-21'] })
  assert.equal(holidayTable.priceUsage('deepseek-official/deepseek-flash', usage, { at: peak }).schedule, 'offPeak')
  assert.equal(holidayTable.priceUsage('deepseek-official/deepseek-flash', usage, { at: peak }).costMicros, 3_040_000)
  // v4-pro schedule from the same official table.
  const pro = table.priceUsage('deepseek-official/deepseek-v4-pro', { inputTokens: 1_000_000, outputTokens: 0 }, { at: sunday })
  assert.equal(pro.costMicros, 4_500_000)
})

test('mission total parent covers execution and evaluation children and denies overflow', () => {
  const ledger = new BudgetLedger({ defaultLimits: { tokensIn: 1000 } })
  assert.equal(missionAccountId('m1'), 'mission:m1:total')
  const mission = openMissionAccount(ledger, 'm1', { limits: { tokensIn: 100 } })
  const exec = openMissionChild(ledger, 'm1', 'execution', 'run1', { limits: { tokensIn: 80 } })
  const evaluation = openMissionChild(ledger, 'm1', 'evaluation', 'grade1', { limits: { tokensIn: 80 } })
  assert.equal(exec, 'mission:m1:execution:run1')
  assert.equal(evaluation, 'mission:m1:evaluation:grade1')
  const r1 = ledger.reserve(exec, { tokensIn: 60 })
  assert.equal(r1.ok, true)
  ledger.settle(r1.reservationId, { tokensIn: 60 })
  const r2 = ledger.reserve(evaluation, { tokensIn: 30 })
  assert.equal(r2.ok, true)
  ledger.settle(r2.reservationId, { tokensIn: 30 })
  const status = ledger.status(mission)
  assert.equal(status.settled.tokensIn, 90)
  assert.deepEqual(new Set(status.childAccountIds), new Set([exec, evaluation]))
  // Evaluation child has 50 of its own left, but mission total only has 10.
  const over = ledger.reserve(evaluation, { tokensIn: 20 })
  assert.equal(over.ok, false)
  assert.equal(over.scopeAccountId, mission)
  assert.equal(over.bucket, 'tokensIn')
  // Unlimited mission account (default openMissionAccount) does not block.
  const openMission = openMissionAccount(ledger, 'm-open')
  const freeChild = openMissionChild(ledger, 'm-open', 'execution', 'run2', { limits: { tokensIn: 1000 } })
  assert.equal(ledger.reserve(freeChild, { tokensIn: 900 }).ok, true)
  assert.equal(ledger.status(openMission).remaining.tokensIn, null)
})

test('session under mission rolls its aux child up to the mission total', () => {
  const ledger = new BudgetLedger({ defaultLimits: { tokensIn: 1000, tokensOut: 1000 } })
  const mission = openMissionAccount(ledger, 'm2', { limits: { tokensIn: 100 } })
  const session = openSessionUnderMission(ledger, 'm2', 'sess-1', { limits: { tokensIn: 1000 } })
  assert.equal(session, 'session:sess-1')
  assert.equal(ledger.accounts.get(session).parentId, mission)
  ledger.openAccount('session:sess-1:aux', { kind: 'auxiliary', parentId: session, limits: { tokensIn: 1000 } })
  const s1 = ledger.reserve(session, { tokensIn: 50 })
  ledger.settle(s1.reservationId, { tokensIn: 50 })
  const s2 = ledger.reserve('session:sess-1:aux', { tokensIn: 40 })
  ledger.settle(s2.reservationId, { tokensIn: 40 })
  assert.equal(ledger.status(mission).settled.tokensIn, 90)
  assert.equal(ledger.status(session).settled.tokensIn, 90)
  const over = ledger.reserve('session:sess-1:aux', { tokensIn: 20 })
  assert.equal(over.ok, false)
  assert.equal(over.scopeAccountId, mission)
})

test('reparentAccount moves an existing session subtree under a mission and rejects cycles', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cairnline-reparent-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'events.jsonl')
  const ledger = new BudgetLedger({ log: new JsonlLog(file), defaultLimits: { tokensIn: 1000 } })
  ledger.openAccount('session:s', { limits: { tokensIn: 1000 } })
  ledger.openAccount('session:s:aux', { kind: 'auxiliary', parentId: 'session:s', limits: { tokensIn: 1000 } })
  const r = ledger.reserve('session:s:aux', { tokensIn: 40 })
  ledger.settle(r.reservationId, { tokensIn: 40 })
  const mission = openMissionAccount(ledger, 'm-reparent', { limits: { tokensIn: 150 } })
  const moved = ledger.reparentAccount('session:s', mission, { reason: 'test bind', actor: 'test' })
  assert.equal(moved.ok, true)
  assert.equal(moved.changed, true)
  assert.equal(ledger.accounts.get('session:s').parentId, mission)
  assert.equal(ledger.status(mission).settled.tokensIn, 40)
  // Cycle: cannot move the mission total under its own descendant.
  const cyclic = ledger.reparentAccount(mission, 'session:s')
  assert.equal(cyclic.ok, false)
  assert.equal(cyclic.code, 'CYCLIC_PARENT')
  assert.equal(ledger.reparentAccount('missing', mission).code, 'UNKNOWN_ACCOUNT')
  assert.equal(ledger.reparentAccount('session:s', 'missing').code, 'UNKNOWN_PARENT')
  // The reparent event survives a restart; mission cap applies to aux spend.
  const reopened = new BudgetLedger({ log: new JsonlLog(file) })
  assert.equal(reopened.accounts.get('session:s').parentId, mission)
  assert.equal(reopened.status(mission).settled.tokensIn, 40)
  const over = reopened.reserve('session:s:aux', { tokensIn: 120 })
  assert.equal(over.ok, false)
  assert.equal(over.scopeAccountId, mission)
})
