// SPDX-License-Identifier: MIT
// ADR-0087: stage-4 long-context / compaction real-provider A/B — seeded corpus,
// external file-only acceptance, pure usage/compaction/aggregation, offline
// self-test, fail-closed credentials and the shared lowered compaction overlay.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { detectLongTask } from '../src/autopilot/auto-pilot.js'
import {
  TASKS, getTask, generateCorpus, getCorpus, buildTruth, checkAudit, scoreRun, aggregateRuns, aggregateVariant,
  usageFromEvents, compactionStats, requestUsages, messageSources, toolCallStats, addUsage, subtractUsage,
  checkCredentials, selfTest, isTransientProviderFailure, compactionPatchYaml, dumpHasCompactionPolicy,
  COMPACTION_POLICY, COMPACTION_THRESHOLD_TOKENS, DSH_DEFAULT_COMPACTION,
  ENTITY_COUNT, CARRY_OVER_IDS, ESCALATION_THRESHOLD, CORPUS_SEED, KINDS, renderStage4Markdown, computeCostMicros,
  cli as stage4Cli,
} from '../scripts/m4-stage4-longcontext-ab.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const script = (n) => path.join(root, 'scripts', n)
const tmp = (t, prefix) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix)); t.after(() => { try { fs.rmSync(d, { recursive: true, force: true }) } catch {} }); return d }
const envWithoutKey = () => { const env = { ...process.env }; delete env.DEEPSEEK_API_KEY; return env }
const isSpawnBlocked = (r) => r?.error?.code === 'EPERM'

test('stage4 defines one long-context audit task with a deterministic corpus and external file-only acceptance', (t) => {
  assert.deepEqual(TASKS.map((x) => x.id), ['audit-consolidation'])
  const task = getTask('audit-consolidation')
  assert.equal(task.category, 'long-context-compaction')
  assert.match(task.prompt, /RULES\.md/); assert.match(task.prompt, /out\/audit\.json/); assert.match(task.prompt, /work\/state\.json/)
  assert.match(task.prompt, new RegExp(`${ENTITY_COUNT} site notes`))
  assert.equal(detectLongTask(task.prompt).detected, false, 'prompt must not trigger Cairnline Auto-Pilot keyword detection')

  const dir = tmp(t, 'cairnline-s4-fixture-')
  task.setup(dir)
  const before = task.check(dir); assert.equal(before.pass, false); assert.equal(before.detail.present, false)
  assert.equal(fs.existsSync(path.join(dir, 'corpus', 'notes', 'A-01.md')), true)
  assert.equal(fs.existsSync(path.join(dir, 'corpus', 'notes', `A-${ENTITY_COUNT}.md`)), true)
  assert.equal(fs.existsSync(path.join(dir, 'RULES.md')), true)
  assert.equal(fs.existsSync(path.join(dir, 'corpus', 'prior-register.md')), true)
  assert.equal(fs.existsSync(path.join(dir, 'out', 'audit.json')), false, 'fixture must not contain the solution')

  const a = generateCorpus(CORPUS_SEED); const b = generateCorpus(CORPUS_SEED); const c = generateCorpus(CORPUS_SEED + 1)
  assert.equal(a.stats.corpusHash, b.stats.corpusHash, 'same seed → same corpus')
  assert.notEqual(a.stats.corpusHash, c.stats.corpusHash, 'different seed → different corpus')
  assert.equal(a.stats.entities, ENTITY_COUNT); assert.equal(a.stats.notesFiles, ENTITY_COUNT)
  assert.ok(a.stats.notesTokensTotal >= 8000, `notes corpus too small: ${a.stats.notesTokensTotal}`)
  const approxBase = 6500
  assert.ok(approxBase + a.stats.corpusTokens > COMPACTION_THRESHOLD_TOKENS, 'corpus + base prompt should cross the lowered compaction threshold')
  for (const id of CARRY_OVER_IDS) assert.match(a.files[`corpus/notes/${id}.md`], /carries forward the last confirmed reading/)
  assert.ok(Object.keys(a.files).every((k) => !/audit\.json$/.test(k)), 'corpus must not ship the deliverable')
  const reread = generateCorpus(); assert.deepEqual(Object.keys(reread.files), Object.keys(a.files))

  task.solution(dir)
  const good = task.check(dir)
  assert.equal(good.pass, true, JSON.stringify(good.detail))
  assert.equal(good.detail.readingsCorrect, ENTITY_COUNT); assert.equal(good.detail.readingsTotal, ENTITY_COUNT)
  assert.equal(good.detail.escalatedOk, true); assert.equal(good.detail.countOk, true); assert.equal(good.detail.totalOk, true)
})

test('stage4 external acceptance rejects a single wrong reading, wrong aggregates, invalid JSON and missing file', (t) => {
  const task = getTask('audit-consolidation'); const truth = getCorpus().truth
  const dir = tmp(t, 'cairnline-s4-accept-')
  task.setup(dir); task.solution(dir)
  const p = path.join(dir, 'out', 'audit.json')
  assert.equal(task.check(dir).pass, true)

  const j = JSON.parse(fs.readFileSync(p, 'utf8'))
  j.readings['A-01'] = truth.readings['A-01'] + 1
  fs.writeFileSync(p, JSON.stringify(j), 'utf8')
  const wrong = task.check(dir); assert.equal(wrong.pass, false); assert.equal(wrong.detail.readingsCorrect, ENTITY_COUNT - 1); assert.equal(wrong.detail.readingsOk, false)

  fs.writeFileSync(p, JSON.stringify({ ...JSON.parse(JSON.stringify({ readings: truth.readings, escalated: truth.escalated, escalatedCount: truth.escalatedCount, escalatedTotal: truth.escalatedTotal })), escalated: truth.escalated.slice(1), escalatedCount: truth.escalatedCount - 1, escalatedTotal: truth.escalatedTotal - 1 }), 'utf8')
  const wrongEsc = task.check(dir); assert.equal(wrongEsc.pass, false); assert.equal(wrongEsc.detail.escalatedOk, false); assert.equal(wrongEsc.detail.totalOk, false)

  fs.writeFileSync(p, JSON.stringify({ readings: truth.readings, escalated: truth.escalated, escalatedCount: truth.escalatedCount }), 'utf8')
  assert.equal(task.check(dir).pass, false, 'missing escalatedTotal must fail')

  fs.writeFileSync(p, '{not json', 'utf8')
  const bad = task.check(dir); assert.equal(bad.pass, false); assert.equal(bad.detail.parseOk, false)

  fs.rmSync(p)
  const missing = task.check(dir); assert.equal(missing.pass, false); assert.equal(missing.detail.present, false)

  // Extra top-level keys are tolerated; missing readings are not.
  fs.writeFileSync(p, JSON.stringify({ readings: truth.readings, escalated: truth.escalated, escalatedCount: truth.escalatedCount, escalatedTotal: truth.escalatedTotal, note: 'extra' }), 'utf8')
  assert.equal(task.check(dir).pass, true)
  const partial = { ...truth.readings }; delete partial['A-02']
  fs.writeFileSync(p, JSON.stringify({ readings: partial, escalated: truth.escalated, escalatedCount: truth.escalatedCount, escalatedTotal: truth.escalatedTotal }), 'utf8')
  assert.equal(task.check(dir).pass, false, 'missing reading must fail')
})

test('stage4 truth is internally consistent (escalation rule, totals, carry-over register)', () => {
  const c = getCorpus(); const t = c.truth; const ids = Object.keys(t.readings)
  assert.equal(ids.length, ENTITY_COUNT)
  const escalated = ids.filter((id) => t.readings[id] >= ESCALATION_THRESHOLD).sort()
  assert.deepEqual(t.escalated, escalated)
  assert.equal(t.escalatedCount, escalated.length)
  assert.equal(t.escalatedTotal, escalated.reduce((a, id) => a + t.readings[id], 0))
  assert.ok(t.escalatedCount >= 3 && t.escalatedCount < ENTITY_COUNT)
  for (const id of ids) assert.ok(Number.isInteger(t.readings[id]) && t.readings[id] > 0)
  const register = c.files['corpus/prior-register.md']
  for (const id of CARRY_OVER_IDS) {
    assert.match(register, new RegExp(`\\| ${id} \\|.*\\| ${t.readings[id]} units \\| no Q4 reading confirmed`))
    const note = c.files[`corpus/notes/${id}.md`]
    assert.equal(note.includes(`**${t.readings[id]} units**`), false, `${id}: carried value must not be presented as a confirmed reading in the note`)
  }
  for (const line of register.split('\n').filter((l) => l.startsWith('| A-') && l.includes('superseded'))) {
    const id = line.split('|')[1].trim(); const v = Number(line.split('|')[3].trim().split(' ')[0])
    assert.notEqual(v, t.readings[id], `${id}: prior-register distractor must differ from the Q4 reading`)
  }
  // Final note phrasing always states the confirmed reading; distractors never use the confirmed wording.
  for (const id of ids) {
    if (CARRY_OVER_IDS.includes(id)) continue
    const note = c.files[`corpus/notes/${id}.md`]
    assert.ok(note.includes(`**${t.readings[id]} units**`), `${id}: confirmed reading missing from its note`)
    assert.equal((note.match(/\*\*\d+ units\*\*/g) ?? []).length, 1, `${id}: exactly one bold confirmed figure expected`)
  }
  const t2 = buildTruth({ ...t.readings }, ids); assert.deepEqual(t2, t)
})

test('stage4 pure scoring: pass needs completed exit AND external acceptance', () => {
  const ok = scoreRun({ taskId: 'audit-consolidation', variant: 'vanilla', repeat: 1, completed: true, durationMs: 10.4, usage: { inputTokens: 5, outputTokens: 2, cacheReadTokens: 7, cacheWriteTokens: 1, requests: 1 }, costMicros: 12, checkPass: true })
  assert.equal(ok.verdict, 'pass'); assert.equal(ok.success, true); assert.equal(ok.falseCompletion, false); assert.equal(ok.durationMs, 10); assert.equal(ok.totalInputTokens, 13)
  const fc = scoreRun({ taskId: 'audit-consolidation', variant: 'cairnline', repeat: 1, completed: true, checkPass: false })
  assert.equal(fc.verdict, 'fail'); assert.equal(fc.falseCompletion, true)
  const crash = scoreRun({ taskId: 'audit-consolidation', variant: 'cairnline', repeat: 1, completed: false, checkPass: false })
  assert.equal(crash.verdict, 'fail'); assert.equal(crash.falseCompletion, false)
  const noExit = scoreRun({ taskId: 'audit-consolidation', variant: 'cairnline', repeat: 1, completed: false, checkPass: true })
  assert.equal(noExit.verdict, 'fail'); assert.equal(noExit.falseCompletion, false)
})

test('stage4 usage/compaction parsing counts the summarizer usage that never appears as assistant/message', () => {
  const events = [
    { type: 'assistant/message', data: { usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 10, cacheWriteTokens: 2 } } },
    { type: 'assistant/message', data: { message: { usage: { inputTokens: 50, outputTokens: 5, cacheReadTokens: 1 } } } },
    { type: 'compaction/start', data: { compactionId: 'c1' } },
    { type: 'compaction/prune', data: { shadowedTokenCount: 300 } },
    { type: 'compaction/summary', data: { compactionId: 'c1', summary: [{ type: 'text', text: '## Handoff checkpoint\n- settled A-01 at 123' }], shadowedTokenCount: 500, provider: 'deepseek-official', model: 'deepseek-flash', usage: { inputTokens: 200, outputTokens: 60, cacheReadTokens: 700, cacheWriteTokens: 0 } } },
    { type: 'compaction/end', data: { compactionId: 'c1' } },
    { type: 'tool/call', data: { name: 'read' } }, { type: 'tool/call', data: { name: 'read' } }, { type: 'tool/result', data: { name: 'read' } },
    { type: 'user/message', data: { source: { kind: 'user' } } }, { type: 'user/message', data: { source: { kind: 'compact-checkpoint' } } },
  ]
  const main = usageFromEvents(events)
  assert.deepEqual(main, { inputTokens: 150, outputTokens: 25, cacheReadTokens: 11, cacheWriteTokens: 2, requests: 2 })
  const comp = compactionStats(events)
  assert.equal(comp.observed, true); assert.equal(comp.starts, 1); assert.equal(comp.summaries, 1); assert.equal(comp.ends, 1); assert.equal(comp.prunes, 1); assert.equal(comp.errors, 0)
  assert.deepEqual(comp.usage, { inputTokens: 200, outputTokens: 60, cacheReadTokens: 700, cacheWriteTokens: 0, requests: 1 })
  assert.equal(comp.shadowedTokens, 800); assert.equal(comp.calls.length, 1); assert.ok(comp.calls[0].summaryTokensEst > 0); assert.equal(comp.calls[0].provider, 'deepseek-official')
  const total = addUsage(main, comp.usage)
  assert.deepEqual(total, { inputTokens: 350, outputTokens: 85, cacheReadTokens: 711, cacheWriteTokens: 2, requests: 3 })
  const delta = subtractUsage(addUsage(total, { inputTokens: 7, outputTokens: 3, cacheReadTokens: 0, cacheWriteTokens: 0, requests: 1 }), total)
  assert.deepEqual(delta, { inputTokens: 7, outputTokens: 3, cacheReadTokens: 0, cacheWriteTokens: 0, requests: 1 })
  assert.equal(toolCallStats(events).count, 2, 'tool calls counted from tool/call only')
  assert.equal(toolCallStats(events).byName.read, 2)
  assert.deepEqual(messageSources(events), { user: 1, 'compact-checkpoint': 1 })
  const ru = requestUsages(events)
  assert.equal(ru.length, 2); assert.equal(ru[0].promptTokens, 112); assert.equal(ru[1].promptTokens, 51)

  // Missing usage is never invented; summary-error / end error / prune are counted.
  const bare = compactionStats([
    { type: 'compaction/start', data: {} }, { type: 'compaction/summary-error', data: {} }, { type: 'compaction/end', data: { error: 'summary is not smaller than the shadowed content' } },
    { type: 'compaction/start', data: {} }, { type: 'compaction/end', data: {} }, { type: 'compaction/summary', data: { summary: 'plain text' } },
  ])
  assert.equal(bare.observed, true); assert.equal(bare.starts, 2); assert.equal(bare.ends, 2); assert.equal(bare.summaryErrors, 1); assert.equal(bare.endErrors, 1); assert.equal(bare.errors, 2)
  assert.equal(bare.usage.requests, 0); assert.equal(bare.summaries, 1); assert.ok(bare.calls[0].summaryTokensEst > 0)
  assert.equal(bare.errorMessages.length, 2); assert.match(bare.errorMessages.join(' '), /not smaller/)
  assert.deepEqual(compactionStats(events).errorMessages, [])
  assert.equal(compactionStats([]).observed, false)
})

test('stage4 aggregation reports pass/falseCompletion/duration/tokens/cost and compaction per task and variant', () => {
  const mk = (o) => scoreRun({ taskId: 'audit-consolidation', repeat: 1, ...o })
  const comp1 = compactionStats([{ type: 'compaction/start', data: {} }, { type: 'compaction/summary', data: { shadowedTokenCount: 100, usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 50 } } }])
  const comp2 = compactionStats([{ type: 'compaction/summary', data: { shadowedTokenCount: 60, usage: { inputTokens: 6, outputTokens: 3, cacheReadTokens: 30 } } }, { type: 'compaction/end', data: { error: 'x' } }])
  const runs = [
    mk({ variant: 'vanilla', repeat: 1, completed: true, durationMs: 100, usage: { inputTokens: 10, outputTokens: 4, cacheReadTokens: 20, requests: 1 }, costMicros: 100, checkPass: true, compaction: comp1, toolCalls: { count: 3 } }),
    mk({ variant: 'vanilla', repeat: 2, completed: true, durationMs: 200, usage: { inputTokens: 20, outputTokens: 6, cacheReadTokens: 30, requests: 1 }, costMicros: 300, checkPass: false, compaction: { observed: false, summaries: 0, starts: 0, errors: 0, prunes: 0, shadowedTokens: 0, usage: { requests: 0 } }, toolCalls: { count: 2 } }),
    mk({ variant: 'cairnline', repeat: 1, completed: true, durationMs: 50, usage: { inputTokens: 5, outputTokens: 2, cacheReadTokens: 9, requests: 1 }, costMicros: 40, checkPass: true, compaction: comp2, toolCalls: { count: 4 } }),
  ]
  const tasks = aggregateRuns(runs); const v = tasks['audit-consolidation'].vanilla
  assert.equal(v.runs, 2); assert.equal(v.passed, 1); assert.equal(v.successRate, 0.5); assert.equal(v.taskSuccessRate, 0.5); assert.equal(v.falseCompletionRate, 0.5)
  assert.equal(v.meanDurationMs, 150); assert.equal(v.totalTokensIn, 30); assert.equal(v.totalTokensOut, 10); assert.equal(v.totalCostMicros, 400); assert.equal(v.meanCostMicrosPerRun, 200)
  assert.equal(v.totalCacheReadTokens, 50); assert.equal(v.totalCacheWriteTokens, 0); assert.equal(v.totalInputTokens, 80); assert.equal(v.totalUsageRequests, 2); assert.equal(v.totalToolCalls, 5)
  assert.equal(v.meanTokensInPerRun, 15); assert.equal(v.meanTokensOutPerRun, 5); assert.equal(v.meanCacheReadTokensPerRun, 25)
  assert.equal(v.compaction.runsWithCompaction, 1); assert.equal(v.compaction.totalSummaries, 1); assert.equal(v.compaction.runsWithFailedCompaction, 0)
  assert.equal(v.compaction.totalShadowedTokens, 100); assert.equal(v.compaction.summarizerTokensIn, 10); assert.equal(v.compaction.summarizerTokensOut, 5); assert.equal(v.compaction.summarizerCacheReadTokens, 50)
  const c = tasks['audit-consolidation'].cairnline
  assert.equal(c.runs, 1); assert.equal(c.passed, 1); assert.equal(c.compaction.runsWithFailedCompaction, 1); assert.equal(c.compaction.totalErrors, 1); assert.equal(c.compaction.totalSummaries, 1)
  assert.deepEqual(Object.keys(tasks['audit-consolidation']), ['vanilla', 'cairnline'])
  // Empty variant aggregates stay well-formed.
  const empty = aggregateVariant([])
  assert.equal(empty.runs, 0); assert.equal(empty.passed, 0); assert.equal(empty.successRate, 0); assert.equal(empty.meanDurationMs, null); assert.equal(empty.meanCostMicrosPerRun, null); assert.equal(empty.compaction.totalSummaries, 0)
  // Real run records keep the summarizer usage in compactionUsage; aggregation must find it even without compaction.usage.
  const fallback = aggregateVariant([mk({ variant: 'vanilla', repeat: 3, completed: true, checkPass: true, usage: { inputTokens: 1, outputTokens: 1, requests: 1 }, costMicros: 1, compaction: { observed: true, starts: 1, summaries: 1, errors: 0, prunes: 0, shadowedTokens: 100 }, compactionUsage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 50, requests: 1 } })])
  assert.equal(fallback.compaction.summarizerTokensIn, 10); assert.equal(fallback.compaction.summarizerTokensOut, 5); assert.equal(fallback.compaction.summarizerCacheReadTokens, 50)
})

test('stage4 compaction policy: identical patch for both variants, verified from dump-config, far below the DSH default threshold', () => {
  const yaml = compactionPatchYaml()
  assert.match(yaml, /- id: compaction-basic/); assert.match(yaml, /thresholdRatio: 0\.012/); assert.match(yaml, /headroomTokens: 0/); assert.match(yaml, /retainTokens: 2500/); assert.match(yaml, /maxTokens: 2000/)
  const good = "- id: compaction-basic\n  name: '@deepseek-ai/dsh-compaction-basic'\n  config:\n    thresholdRatio: 0.012\n    headroomTokens: 0\n    retainTokens: 2500\n    maxTokens: 2000\n- id: command-compact\n"
  const dflt = "- id: compaction-basic\n  name: '@deepseek-ai/dsh-compaction-basic'\n- id: command-compact\n"
  assert.equal(dumpHasCompactionPolicy(good), true)
  assert.equal(dumpHasCompactionPolicy(dflt), false)
  assert.equal(dumpHasCompactionPolicy(good.replace('retainTokens: 2500', 'retainTokens: 9999')), false)
  assert.equal(dumpHasCompactionPolicy(''), false)
  assert.equal(COMPACTION_THRESHOLD_TOKENS, Math.floor(COMPACTION_POLICY.contextWindow * COMPACTION_POLICY.thresholdRatio))
  assert.equal(COMPACTION_THRESHOLD_TOKENS, 12582)
  assert.ok(COMPACTION_POLICY.retainTokens < COMPACTION_THRESHOLD_TOKENS && COMPACTION_POLICY.maxTokens > 0)
  assert.ok(COMPACTION_THRESHOLD_TOKENS < Math.floor(COMPACTION_POLICY.contextWindow * DSH_DEFAULT_COMPACTION.thresholdRatio) / 10, 'lowered threshold must be far below the DSH default')
  // The DSH default policy would not fire on this corpus.
  assert.ok(COMPACTION_POLICY.contextWindow * DSH_DEFAULT_COMPACTION.thresholdRatio > 500000)
})

test('stage4 cost helper prices the official route (off-peak arithmetic, cache-read priced)', async () => {
  const { PriceTable } = await import('../src/budget/pricing.js')
  const { officialPriceRoutes, officialPricingMeta } = await import('../src/config.js')
  const pricer = new PriceTable(officialPriceRoutes(), officialPricingMeta())
  const usage = { inputTokens: 350, outputTokens: 85, cacheReadTokens: 711, cacheWriteTokens: 2, requests: 3 }
  const priced = pricer.priceUsage('deepseek-official/deepseek-flash', usage, { at: Date.UTC(2026, 11, 25, 14, 0, 0) })
  assert.equal(priced.costMicros, Math.round(350 * 1 + 85 * 4 + 711 * 0.02 + 2 * 1))
  const now = computeCostMicros(pricer, usage)
  assert.ok(Number.isFinite(now) && now > 0, `cost ${now}`)
  const peak = pricer.priceUsage('deepseek-official/deepseek-flash', usage, { at: Date.UTC(2026, 11, 25, 3, 0, 0) })
  assert.ok(peak.costMicros > priced.costMicros, 'peak pricing should be higher than off-peak')
  assert.equal(computeCostMicros(pricer, { requests: 0 }), null)
  assert.equal(computeCostMicros(pricer, null), null)
})

test('stage4 credential check is env-only and fail-closed without DEEPSEEK_API_KEY', () => {
  const missing = checkCredentials({}); assert.equal(missing.ok, false); assert.equal(missing.code, 'MISSING_API_KEY'); assert.match(missing.message, /DEEPSEEK_API_KEY missing/); assert.match(missing.message, /fail-closed/)
  assert.equal(checkCredentials({ DEEPSEEK_API_KEY: '' }).ok, false)
  assert.equal(checkCredentials({ DEEPSEEK_API_KEY: 'sk-placeholder' }).ok, true)
})

test('stage4 --self-test runs offline (no key, no network) through the CLI code path and writes a clearly-labelled self-test report', async (t) => {
  const dir = tmp(t, 'cairnline-s4-selftest-'); const out = path.join(dir, 'selftest.json'); const logs = []
  const code = await stage4Cli(['--self-test', '--self-test-out', out], { env: envWithoutKey(), log: (...a) => logs.push(a.join(' ')), error: () => {} })
  assert.equal(code, 0)
  const report = JSON.parse(fs.readFileSync(out, 'utf8'))
  assert.equal(report.pass, true, JSON.stringify(report.checks.filter((c) => !c.pass)))
  assert.equal(report.kind, KINDS.selftest); assert.equal(report.realProvider, false)
  assert.ok(report.checks.length >= 14)
  assert.ok(!('tasks' in report) && !('runs' in report), 'self-test report must not contain benchmark measurements')
  assert.equal(fs.existsSync(out.replace(/\.json$/i, '.md')), true)
  assert.match(logs.join('\n'), /result: PASS/)
})

test('stage4 --self-test as a real child process (skipped only when the sandbox blocks spawn)', (t) => {
  const dir = tmp(t, 'cairnline-s4-selftest-spawn-'); const out = path.join(dir, 'selftest.json')
  const r = spawnSync(process.execPath, [script('m4-stage4-longcontext-ab.mjs'), '--self-test', '--self-test-out', out], { cwd: root, env: envWithoutKey(), encoding: 'utf8', timeout: 60000, windowsHide: true })
  if (isSpawnBlocked(r)) { t.skip('sandbox blocks spawning child processes (EPERM); covered in-process by the previous test'); return }
  assert.equal(r.status, 0, r.stderr || r.stdout)
  const report = JSON.parse(fs.readFileSync(out, 'utf8'))
  assert.equal(report.pass, true); assert.equal(report.kind, KINDS.selftest)
})

test('stage4 selfTest() function passes in-process', async () => {
  const report = await selfTest()
  assert.equal(report.pass, true, JSON.stringify(report.checks.filter((c) => !c.pass)))
  assert.equal(report.checks.length, 14)
})

test('stage4 real run fails closed without DEEPSEEK_API_KEY through the CLI code path (exit 2, clear error, no report written)', async (t) => {
  const dir = tmp(t, 'cairnline-s4-nokey-'); const out = path.join(dir, 'm4-stage4-longcontext-ab.json'); const errs = []; const env = envWithoutKey()
  const code = await stage4Cli(['--out', out], { env, log: () => {}, error: (...a) => errs.push(a.join(' ')) })
  assert.equal(code, 2); assert.match(errs.join('\n'), /DEEPSEEK_API_KEY missing \(env only\)/); assert.match(errs.join('\n'), /fail-closed/)
  assert.equal(fs.existsSync(out), false, 'no-key run must not write a report')
  assert.equal(fs.existsSync(out.replace(/\.json$/i, '.md')), false, 'no-key run must not write a markdown report either')
})

test('stage4 no-key child process exits 2 and writes nothing (skipped only when the sandbox blocks spawn)', (t) => {
  const dir = tmp(t, 'cairnline-s4-nokey-spawn-'); const out = path.join(dir, 'm4-stage4-longcontext-ab.json')
  const r = spawnSync(process.execPath, [script('m4-stage4-longcontext-ab.mjs'), '--out', out], { cwd: root, env: envWithoutKey(), encoding: 'utf8', timeout: 60000, windowsHide: true })
  if (isSpawnBlocked(r)) { t.skip('sandbox blocks spawning child processes (EPERM); covered in-process by the previous test'); return }
  assert.equal(r.status, 2, r.stderr || r.stdout); assert.match(r.stderr || '', /DEEPSEEK_API_KEY missing \(env only\)/); assert.equal(fs.existsSync(out), false)
})

test('stage4 retry classifier: only transport/timeout failures are transient, never a completed bad answer', () => {
  assert.equal(isTransientProviderFailure({ status: 1, timedOut: false, finalReasonKind: 'error', stderr: 'dsh: TRANSPORT: DeepSeek Messages transport failed' }), true)
  assert.equal(isTransientProviderFailure({ status: 1, timedOut: false, finalReasonKind: null, stderr: 'could not reach https://api.deepseek.com/models' }), true)
  assert.equal(isTransientProviderFailure({ status: null, timedOut: true, finalReasonKind: null, stderr: '' }), true)
  assert.equal(isTransientProviderFailure(undefined), false)
  assert.equal(isTransientProviderFailure({ status: 0, timedOut: false, finalReasonKind: 'completed', stderr: '' }), false)
  assert.equal(isTransientProviderFailure({ status: 0, timedOut: false, finalReasonKind: 'error', stderr: 'TRANSPORT' }), false)
  assert.equal(isTransientProviderFailure({ status: 2, timedOut: false, finalReasonKind: null, stderr: 'ENOENT: bug in harness' }), false)
})

test('stage4 markdown renderer prints aggregates, compaction observations, per-run rows and the honest caveat', () => {
  const comp = compactionStats([{ type: 'compaction/start', data: {} }, { type: 'compaction/summary', data: { shadowedTokenCount: 500, usage: { inputTokens: 10, outputTokens: 60, cacheReadTokens: 700 } } }, { type: 'compaction/end', data: {} }])
  const run = scoreRun({ taskId: 'audit-consolidation', variant: 'vanilla', repeat: 1, completed: true, durationMs: 1234, usage: { inputTokens: 100, outputTokens: 50, cacheReadTokens: 900, requests: 3 }, costMicros: 700, checkPass: true, checkDetail: { readingsCorrect: 32, readingsTotal: 32, escalatedOk: true, totalOk: true }, compaction: comp, context: { firstRequestTokens: 6500, peakRequestTokens: 12000 }, infraRetries: 0 })
  const report = {
    generatedAt: '2026-01-01T00:00:00.000Z', kind: KINDS.real, realProvider: true, pilot: true, dshVersion: 'test', node: 'test', repeats: 1, timeoutMs: 1000, maxAttempts: 2,
    provider: { name: 'DeepSeek chat', baseUrl: 'https://api.deepseek.com/anthropic', model: 'deepseek-flash' },
    corpus: getCorpus().stats,
    compactionPolicy: { configured: { ...COMPACTION_POLICY }, resolvedThresholdTokens: COMPACTION_THRESHOLD_TOKENS },
    compactionObserved: true, compactionClaim: 'DSH compaction/* events observed', totalCostMicros: 700,
    tasks: aggregateRuns([run]), runs: [run], caveat: 'synthetic caveat (unit test only)',
  }
  const md = renderStage4Markdown(report)
  assert.match(md, /每任务 × 变体聚合/); assert.match(md, /Compaction 观测/); assert.match(md, /\| vanilla \| 1 \| pass \|/); assert.match(md, /synthetic caveat/)
  assert.match(md, /compaction observed in session events: \*\*YES\*\*/)
  assert.match(md, /0\.0007/) // 700 micro-CNY → ¥0.0007
  assert.match(md, /\| cairnline \| 0\/0 \|/)
})
