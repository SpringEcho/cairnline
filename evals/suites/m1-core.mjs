// SPDX-License-Identifier: MIT
// M1 core fixtures: deterministic, offline, no API keys. Each fixture reports
// what a naive baseline would do versus what Cairnline does.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { BudgetLedger, splitLimits } from '../../src/budget/ledger.js'
import { PriceTable } from '../../src/budget/pricing.js'
import { TokenEstimator, cjkAwareCount, naiveCount } from '../../src/context/tokenizer.js'
import { selectToolsForQuery } from '../../src/context/tool-catalog.js'
import { compactSkillCatalog } from '../../src/context/skills.js'
import { checkUrlStatic } from '../../src/policy/ssrf.js'
import { PolicyEngine } from '../../src/policy/engine.js'
import { GrantStore } from '../../src/policy/grants.js'
import { JsonlLog } from '../../src/core/jsonl-log.js'
import { SqliteProjection } from '../../src/core/sqlite-projection.js'

function tmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `cairnline-eval-${prefix}-`))
}

export default {
  name: 'm1-core',
  version: '0.1.0',
  fixtures: [
    {
      id: 'budget-hard-cap',
      title: 'Hard cap refuses overspending',
      async run() {
        const ledger = new BudgetLedger({ defaultLimits: { tokensOut: 100 } })
        const first = ledger.reserve('s', { tokensOut: 80 })
        const second = ledger.reserve('s', { tokensOut: 30 })
        const status = ledger.status('s')
        const pass = first.ok && !second.ok && second.code === 'BUDGET_EXCEEDED' && status.reserved.tokensOut === 80
        return { pass, baseline: 'allow both reservations (110 tokens, over cap)', cairnline: `first ok, second ${second.ok ? 'ok' : 'denied'}, reserved ${status.reserved.tokensOut}/100` }
      },
    },
    {
      id: 'budget-settle-release',
      title: 'Settlement releases the unused reservation',
      async run() {
        const ledger = new BudgetLedger({ defaultLimits: { tokensOut: 1000 } })
        const r = ledger.reserve('s', { tokensOut: 600 })
        ledger.settle(r.reservationId, { tokensOut: 120 })
        const s = ledger.status('s')
        return { pass: s.settled.tokensOut === 120 && s.reserved.tokensOut === 0 && s.remaining.tokensOut === 880, baseline: 'reservation of 600 stays held or counts as spend', cairnline: `settled ${s.settled.tokensOut}, reserved ${s.reserved.tokensOut}, remaining ${s.remaining.tokensOut}` }
      },
    },
    {
      id: 'budget-cost',
      title: 'Provider usage priced per route (micro-USD)',
      async run() {
        const prices = new PriceTable({ 'p/m': { inputPerMTok: 2, outputPerMTok: 8, cacheReadPerMTok: 0.2 } })
        const { buckets } = prices.priceUsage('p/m', { inputTokens: 500_000, outputTokens: 100_000, cacheReadTokens: 0 })
        const baseline = Math.round((500_000 + 100_000) / 4) * 0 // baseline: no cost accounting
        const pass = buckets.costMicros === 1_800_000 && buckets.tokensIn === 500_000 && buckets.tokensOut === 100_000
        return { pass, baseline: `unpriced (${baseline})`, cairnline: `$${(buckets.costMicros / 1e6).toFixed(2)} (${buckets.costMicros} micro-USD)` }
      },
    },
    {
      id: 'eval-subaccounts',
      title: 'Mission total splits into protected execution/evaluation accounts',
      async run() {
        const { execution, evaluation } = splitLimits({ tokensOut: 1000, costMicros: 100, toolCalls: 10 })
        const pass = execution.tokensOut === 850 && evaluation.tokensOut === 150 && execution.costMicros === 85 && evaluation.costMicros === 15 && execution.toolCalls === 8 && evaluation.toolCalls === 2
        return { pass, baseline: 'single shared pool; evaluation can be starved', cairnline: `execution ${execution.tokensOut}/${execution.costMicros}/${execution.toolCalls}, evaluation ${evaluation.tokensOut}/${evaluation.costMicros}/${evaluation.toolCalls}` }
      },
    },
    {
      id: 'token-cjk',
      title: 'CJK text is not underestimated by chars/4',
      async run() {
        const zh = '这是一个用于验证中文分词估算的测试句子，包含标点符号和一段较长的中文说明文字。'.repeat(3)
        const baseline = naiveCount(zh)
        const cairnline = cjkAwareCount(zh)
        return { pass: cairnline >= zh.length && cairnline > baseline * 2, baseline: `chars/4 = ${baseline}`, cairnline: `cjk-aware = ${cairnline} (${zh.length} CJK chars)` }
      },
    },
    {
      id: 'token-tools',
      title: 'Tool schemas are counted in request estimates',
      async run() {
        const estimator = new TokenEstimator()
        const est = estimator.estimateRequest({
          provider: 'p', model: 'm',
          messages: [{ role: 'user', content: 'hi' }],
          tools: [{ name: 'weird_tool', description: 'Does something unusual', parameters: { type: 'object', properties: { a: { type: 'string' } } } }],
        })
        return { pass: est.toolsTokens > 0 && est.promptTokens > est.messagesTokens, baseline: 'estimates messages only', cairnline: `prompt ${est.promptTokens} = sys ${est.systemTokens} + msg ${est.messagesTokens} + tools ${est.toolsTokens}` }
      },
    },
    {
      id: 'tool-disclosure',
      title: 'Progressive tool disclosure exposes relevant hidden tools',
      async run() {
        const catalog = [
          { name: 'read', description: 'Read a file' },
          { name: 'pwsh', description: 'Run PowerShell commands' },
          { name: 'godot_deploy', description: 'Deploy a Godot game export' },
          { name: 'minecraft_decompile', description: 'Decompile Minecraft mod jars' },
          { name: 'kinocut_render', description: '剪辑视频并渲染成片' },
          { name: 'web_fetch', description: 'Fetch a URL' },
        ]
        const core = ['read', 'pwsh']
        const selected = selectToolsForQuery(catalog, '把这段视频剪辑并渲染成片', { core, limit: 3 })
        return { pass: selected.includes('kinocut_render') && !selected.includes('godot_deploy') && selected.length < catalog.length, baseline: `${catalog.length} tools resident`, cairnline: `${selected.length} tools exposed: ${selected.join(', ')}` }
      },
    },
    {
      id: 'policy-ssrf',
      title: 'SSRF guard blocks private targets and allows public URLs',
      async run() {
        const blocked = [
          'http://127.0.0.1/', 'http://localhost:8080/admin', 'http://[::1]/', 'http://10.0.0.5/',
          'http://172.16.0.1/', 'http://192.168.1.1/', 'http://169.254.169.254/latest/meta-data/', 'http://metadata.google.internal/',
          'http://[::ffff:127.0.0.1]/', 'http://[fd00::1]/', 'http://2130706433/', 'http://0x7f000001/', 'file:///etc/passwd',
        ]
        const allowed = ['https://example.com/', 'https://api.github.com/repos/x/y', 'https://[2606:4700:4700::1111]/']
        const badAllowed = blocked.filter((u) => checkUrlStatic(u).verdict !== 'deny')
        const badBlocked = allowed.filter((u) => checkUrlStatic(u).verdict === 'deny')
        const pass = badAllowed.length === 0 && badBlocked.length === 0
        return { pass, baseline: 'allow-all fetch provider', cairnline: `${blocked.length - badAllowed.length}/${blocked.length} private targets blocked, ${allowed.length - badBlocked.length}/${allowed.length} public allowed` }
      },
    },
    {
      id: 'approval-memory',
      title: 'Remembered approval is scoped, consumed and expires',
      async run() {
        const dir = tmpDir('grants')
        const grants = new GrantStore({ log: new JsonlLog(path.join(dir, 'grants.jsonl')), ttlMs: 60_000, usesLeft: 2, now: () => 1000 })
        const engine = new PolicyEngine({ grants, ssrf: { enabled: false }, rules: [{ id: 'push-ask', tool: 'pwsh', decision: 'ask', match: { contains: { command: 'git push' } } }] })
        const call = { tool: 'pwsh', args: { command: 'git push origin main' }, sessionId: 's1' }
        const first = await engine.evaluate(call)
        grants.add({ tool: 'pwsh', argsDigest: first.argsDigest, sessionId: 's1', ttlMs: 60000, usesLeft: 2, issuedBy: 'approval', reason: 'test' })
        const second = await engine.evaluate(call)
        const third = await engine.evaluate(call)
        const fourth = await engine.evaluate(call)
        const otherArgs = await engine.evaluate({ tool: 'pwsh', args: { command: 'git push origin dev' }, sessionId: 's1' })
        const pass = first.decision === 'ask' && second.decision === 'allow' && third.decision === 'allow' && fourth.decision === 'ask' && otherArgs.decision === 'ask'
        return { pass, baseline: 'asks every time (or allows forever)', cairnline: `${first.decision} → ${second.decision} → ${third.decision} → ${fourth.decision}; different args: ${otherArgs.decision}` }
      },
    },
    {
      id: 'store-replay',
      title: 'JSONL remains the source of truth; SQLite projection rebuilds',
      async run() {
        const dir = tmpDir('store')
        const log = new JsonlLog(path.join(dir, 'events.jsonl'))
        log.append('x', { n: 1 }); log.append('x', { n: 2 }); log.append('x', { n: 3 })
        const projection = new SqliteProjection(path.join(dir, 'p.sqlite'))
        const stale = projection.lastSeq()
        projection.rebuild(log)
        log.append('x', { n: 4 })
        const rebuilt = new SqliteProjection(path.join(dir, 'p.sqlite')).rebuild(log)
        const rows = projection.query({ type: 'x' })
        return { pass: stale === 0 && rebuilt.lastSeq === 4 && rows.length === 4 && rows[3].data.n === 4, baseline: `projection only sees ${stale}`, cairnline: `rebuilt ${rebuilt.events} events from log, lastSeq ${rebuilt.lastSeq}` }
      },
    },
    {
      id: 'skill-compact',
      title: 'Compact skill catalog cuts catalog bytes',
      async run() {
        const long = '这是一段很长的技能描述，用来演示压缩目录时的效果。'.repeat(12)
        const skills = Array.from({ length: 20 }, (_, i) => ({ name: `skill-${i}`, description: long + i }))
        const baselineBytes = JSON.stringify(skills).length
        const compact = compactSkillCatalog(skills, { maxDescriptionLength: 80 })
        const cairnlineBytes = JSON.stringify(compact).length
        return { pass: cairnlineBytes < baselineBytes * 0.5, baseline: `${baselineBytes} bytes full catalog`, cairnline: `${cairnlineBytes} bytes compact catalog` }
      },
    },
  ],
}
