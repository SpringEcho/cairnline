// SPDX-License-Identifier: MIT
// ADR-0082: stage-3 real-provider A/B task definitions, offline self-test, fail-closed and stage3 aggregation.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { TASKS, getTask, scoreRun, aggregateRuns, usageFromEvents, subtractUsage, addUsage, checkCredentials, selfTest, isTransientProviderFailure, cli as stage3Cli } from '../scripts/m4-stage3-ab.mjs'
import { buildStage3Summary, STAGE3_REAL_TASKS, cli as reportCli } from '../scripts/m4-stage3-report.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const script = (n) => path.join(root, 'scripts', n)
const tmp = (t, prefix) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix)); t.after(() => { try { fs.rmSync(d, { recursive: true, force: true }) } catch {} }); return d }
const envWithoutKey = () => { const env = { ...process.env }; delete env.DEEPSEEK_API_KEY; return env }
const isSpawnBlocked = (r) => r?.error?.code === 'EPERM'

test('stage3 defines both new categories with self-contained fixtures and external file acceptance', (t) => {
  assert.deepEqual(TASKS.map((x) => x.id).sort(), ['parallel-conflict', 'restart-resume'])
  assert.deepEqual([...STAGE3_REAL_TASKS].sort(), ['parallel-conflict', 'restart-resume'])
  for (const task of TASKS) {
    const dir = tmp(t, `cairnline-s3-fixture-${task.id}-`)
    task.setup(dir)
    assert.equal(task.check(dir).pass, false, `${task.id}: fresh fixture must fail`)
    if (task.killWhen) assert.equal(task.killWhen(dir), false, `${task.id}: kill trigger must start false`)
    task.solution(dir)
    const good = task.check(dir); assert.equal(good.pass, true, `${task.id}: valid final files must pass: ${JSON.stringify(good.detail)}`)
    if (task.killWhen) assert.equal(task.killWhen(dir), true, `${task.id}: kill trigger must fire after step 1`)
    const victim = task.id === 'parallel-conflict' ? path.join(dir, 'shared.txt') : path.join(dir, 'out', 'derived.txt')
    fs.writeFileSync(victim, 'tampered\n', 'utf8')
    assert.equal(task.check(dir).pass, false, `${task.id}: damaged file must fail external acceptance`)
  }
  // External acceptance ignores model self-report: only files on disk matter.
  const p = tmp(t, 'cairnline-s3-external-')
  getTask('parallel-conflict').setup(p)
  assert.equal(getTask('parallel-conflict').check(p).pass, false)
  assert.ok(getTask('parallel-conflict').prompt.length > 50)
  assert.match(getTask('parallel-conflict').prompt, /parallel|in any order/i)
  assert.match(getTask('restart-resume').resumePrompt, /Continue the interrupted task/i)
})

test('stage3 pure scoring/usage/aggregation functions', () => {
  const runs = [
    scoreRun({ taskId: 'parallel-conflict', variant: 'vanilla', repeat: 1, completed: true, durationMs: 100, usage: { inputTokens: 10, outputTokens: 4, requests: 1 }, costMicros: 100, checkPass: true }),
    scoreRun({ taskId: 'parallel-conflict', variant: 'vanilla', repeat: 2, completed: true, durationMs: 200, usage: { inputTokens: 20, outputTokens: 6, requests: 1 }, costMicros: 300, checkPass: false }),
    scoreRun({ taskId: 'parallel-conflict', variant: 'cairnline', repeat: 1, completed: false, durationMs: 50, checkPass: false }),
    scoreRun({ taskId: 'restart-resume', variant: 'cairnline', repeat: 1, completed: true, durationMs: 80, usage: { inputTokens: 5, outputTokens: 2, requests: 1 }, costMicros: 50, checkPass: true }),
  ]
  assert.equal(runs[0].verdict, 'pass'); assert.equal(runs[0].falseCompletion, false)
  assert.equal(runs[1].verdict, 'fail'); assert.equal(runs[1].falseCompletion, true)
  assert.equal(runs[2].falseCompletion, false, 'a crash without completion is not a false completion')
  const tasks = aggregateRuns(runs)
  const v = tasks['parallel-conflict'].vanilla
  assert.equal(v.runs, 2); assert.equal(v.passed, 1); assert.equal(v.taskSuccessRate, 0.5); assert.equal(v.falseCompletionRate, 0.5); assert.equal(v.meanDurationMs, 150); assert.equal(v.totalTokensIn, 30); assert.equal(v.totalTokensOut, 10); assert.equal(v.totalCostMicros, 400); assert.equal(v.meanCostMicrosPerRun, 200)
  assert.equal(tasks['parallel-conflict'].cairnline.runs, 1); assert.equal(tasks['parallel-conflict'].cairnline.passed, 0)
  assert.equal(tasks['restart-resume'].vanilla.runs, 0); assert.equal(tasks['restart-resume'].cairnline.runs, 1)
  const u = usageFromEvents([{ type: 'assistant/message', data: { usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 10 } } }, { type: 'assistant/message', data: { message: { usage: { inputTokens: 50, outputTokens: 5 } } } }, { type: 'tool/call', data: { name: 'x' } }])
  assert.deepEqual({ input: u.inputTokens, output: u.outputTokens, requests: u.requests }, { input: 150, output: 25, requests: 2 })
  const delta = subtractUsage(addUsage(u, { inputTokens: 7, outputTokens: 3, cacheReadTokens: 0, cacheWriteTokens: 0, requests: 1 }), u)
  assert.deepEqual({ input: delta.inputTokens, output: delta.outputTokens, requests: delta.requests }, { input: 7, output: 3, requests: 1 })
})

test('credential check is env-only and fail-closed without DEEPSEEK_API_KEY', () => {
  const missing = checkCredentials({}); assert.equal(missing.ok, false); assert.equal(missing.code, 'MISSING_API_KEY'); assert.match(missing.message, /DEEPSEEK_API_KEY missing/); assert.match(missing.message, /fail-closed/)
  assert.equal(checkCredentials({ DEEPSEEK_API_KEY: '' }).ok, false)
  assert.equal(checkCredentials({ DEEPSEEK_API_KEY: 'sk-placeholder' }).ok, true)
})

test('stage3 --self-test runs offline (no key, no network) through the CLI code path and writes a clearly-labelled self-test report', async (t) => {
  const dir = tmp(t, 'cairnline-s3-selftest-'); const out = path.join(dir, 'selftest.json'); const logs = []
  const code = await stage3Cli(['--self-test', '--self-test-out', out], { env: envWithoutKey(), log: (...a) => logs.push(a.join(' ')), error: () => {} })
  assert.equal(code, 0)
  const report = JSON.parse(fs.readFileSync(out, 'utf8'))
  assert.equal(report.pass, true); assert.equal(report.kind, 'm4-stage3-ab-selftest'); assert.equal(report.realProvider, false)
  assert.ok(report.checks.length >= 10); assert.ok(report.checks.every((c) => c.pass === true), JSON.stringify(report.checks.filter((c) => !c.pass)))
  assert.ok(!('tasks' in report) && !('runs' in report), 'self-test report must not contain benchmark measurements')
  assert.ok(fs.existsSync(out.replace(/\.json$/i, '.md')))
  assert.match(logs.join('\n'), /result: PASS/)
})

test('stage3 --self-test as a real child process (skipped only when the sandbox blocks spawn)', (t) => {
  const dir = tmp(t, 'cairnline-s3-selftest-spawn-'); const out = path.join(dir, 'selftest.json')
  const r = spawnSync(process.execPath, [script('m4-stage3-ab.mjs'), '--self-test', '--self-test-out', out], { cwd: root, env: envWithoutKey(), encoding: 'utf8', timeout: 60000, windowsHide: true })
  if (isSpawnBlocked(r)) { t.skip('sandbox blocks spawning child processes (EPERM); covered in-process by the previous test'); return }
  assert.equal(r.status, 0, r.stderr || r.stdout); assert.equal(JSON.parse(fs.readFileSync(out, 'utf8')).pass, true)
})

test('stage3 selfTest() function passes in-process', async () => {
  const report = await selfTest()
  assert.equal(report.pass, true, JSON.stringify(report.checks.filter((c) => !c.pass)))
})

test('stage3 real run fails closed without DEEPSEEK_API_KEY through the CLI code path (exit 2, clear error, no report written)', async (t) => {
  const dir = tmp(t, 'cairnline-s3-nokey-'); const out = path.join(dir, 'm4-stage3-ab.json'); const errs = []; const env = envWithoutKey()
  const code = await stage3Cli(['--out', out], { env, log: () => {}, error: (...a) => errs.push(a.join(' ')) })
  assert.equal(code, 2); assert.match(errs.join('\n'), /DEEPSEEK_API_KEY missing \(env only\)/); assert.match(errs.join('\n'), /fail-closed/)
  assert.equal(fs.existsSync(out), false, 'no-key run must not write a report')
})

test('stage3 no-key child process exits 2 and writes nothing (skipped only when the sandbox blocks spawn)', (t) => {
  const dir = tmp(t, 'cairnline-s3-nokey-spawn-'); const out = path.join(dir, 'm4-stage3-ab.json')
  const r = spawnSync(process.execPath, [script('m4-stage3-ab.mjs'), '--out', out], { cwd: root, env: envWithoutKey(), encoding: 'utf8', timeout: 60000, windowsHide: true })
  if (isSpawnBlocked(r)) { t.skip('sandbox blocks spawning child processes (EPERM); covered in-process by the previous test'); return }
  assert.equal(r.status, 2, r.stderr || r.stdout); assert.match(r.stderr || '', /DEEPSEEK_API_KEY missing \(env only\)/); assert.equal(fs.existsSync(out), false)
})

function syntheticStage3() {
  const runs = [
    scoreRun({ taskId: 'parallel-conflict', variant: 'vanilla', repeat: 1, completed: true, durationMs: 100, usage: { inputTokens: 10, outputTokens: 4, requests: 1 }, costMicros: 100, checkPass: true }),
    scoreRun({ taskId: 'parallel-conflict', variant: 'cairnline', repeat: 1, completed: true, durationMs: 90, usage: { inputTokens: 10, outputTokens: 3, requests: 1 }, costMicros: 90, checkPass: true }),
    scoreRun({ taskId: 'restart-resume', variant: 'vanilla', repeat: 1, completed: false, durationMs: 60, checkPass: false }),
    scoreRun({ taskId: 'restart-resume', variant: 'cairnline', repeat: 1, completed: true, durationMs: 50, usage: { inputTokens: 5, outputTokens: 2, requests: 1 }, costMicros: 40, checkPass: true }),
  ]
  return { kind: 'm4-stage3-ab', realProvider: true, generatedAt: '2026-01-01T00:00:00.000Z', repeats: 1, dshVersion: 'test', node: 'test', caveat: 'synthetic (unit test only)', runs, tasks: aggregateRuns(runs) }
}
function syntheticStage2() {
  return { generatedAt: '2025-12-31T00:00:00.000Z', kind: 'm4-stage2-summary-v1', categories: [{ id: 'parallel-conflict', status: 'cairnline-only', cairnline: { pass: true, checks: { mergedFilesPresent: true } }, vanilla: { status: 'not-supported' } }, { id: 'restart-resume', status: 'cairnline-only', cairnline: { deterministicPass: true, realHostKillPass: true }, vanilla: { status: 'not-supported' } }, { id: 'code-repair', status: 'no-gap', cairnline: { taskSuccessRate: 1 }, vanilla: { taskSuccessRate: 1 } }], verdict: { gaps: [], noGaps: ['code-repair'], cairnlineOnly: ['parallel-conflict', 'restart-resume'], others: [] }, caveat: 's2' }
}

test('stage3 summary builder folds real A/B into new categories, keeps capability flags, and does not mutate stage2', () => {
  const stage2 = syntheticStage2(); const snapshot = JSON.parse(JSON.stringify(stage2))
  const summary = buildStage3Summary({ stage3: syntheticStage3(), stage2, now: '2026-01-02T00:00:00.000Z' })
  assert.deepEqual(stage2, snapshot, 'stage2 input must not be mutated')
  assert.equal(summary.kind, 'm4-stage3-summary-v1'); assert.equal(summary.categories.length, 3)
  const pc = summary.categories.find((c) => c.id === 'parallel-conflict')
  assert.equal(pc.status, 'no-gap'); assert.match(pc.type, /real-provider/); assert.equal(pc.cairnline.runs, 1); assert.equal(pc.cairnline.totalCostMicros, 90); assert.equal(pc.cairnline.totalTokensOut, 3); assert.equal(pc.cairnline.pass, true); assert.equal(pc.cairnline.checks.mergedFilesPresent, true); assert.equal(pc.vanilla.runs, 1)
  const rr = summary.categories.find((c) => c.id === 'restart-resume')
  assert.equal(rr.status, 'gap'); assert.equal(rr.cairnline.taskSuccessRate, 1); assert.equal(rr.cairnline.deterministicPass, true); assert.equal(rr.cairnline.realHostKillPass, true); assert.equal(rr.vanilla.taskSuccessRate, 0)
  assert.ok(summary.verdict.gaps.includes('restart-resume')); assert.ok(summary.verdict.noGaps.includes('parallel-conflict') && summary.verdict.noGaps.includes('code-repair'))
  assert.equal(summary.categories.every((c) => c.id !== 'parallel-conflict' || (Number.isFinite(c.cairnline.runs) && Number.isFinite(c.cairnline.totalCostMicros))), true)
})

test('stage3-report CLI refuses missing, self-test or empty reports and writes nothing', async (t) => {
  const dir = tmp(t, 'cairnline-s3-report-refuse-'); const outDir = path.join(dir, 'out'); const runReport = async (args) => { const errs = []; const code = await reportCli([...args, '--out-dir', outDir], { log: () => {}, error: (...a) => errs.push(a.join(' ')) }); return { code, err: errs.join('\n') } }
  const missing = await runReport(['--stage3', path.join(dir, 'nope.json')])
  assert.equal(missing.code, 1); assert.match(missing.err, /no summary written/); assert.equal(fs.existsSync(path.join(outDir, 'stage3-summary.json')), false)
  const selftest = path.join(dir, 'selftest.json'); fs.writeFileSync(selftest, JSON.stringify({ kind: 'm4-stage3-ab-selftest', realProvider: false, pass: true, runs: [] }), 'utf8')
  const fake = await runReport(['--stage3', selftest])
  assert.equal(fake.code, 1); assert.match(fake.err, /not a real-provider/); assert.equal(fs.existsSync(path.join(outDir, 'stage3-summary.json')), false)
  const empty = path.join(dir, 'empty.json'); fs.writeFileSync(empty, JSON.stringify({ kind: 'm4-stage3-ab', realProvider: true, runs: [] }), 'utf8')
  const noRuns = await runReport(['--stage3', empty])
  assert.equal(noRuns.code, 1); assert.match(noRuns.err, /no runs/); assert.equal(fs.existsSync(path.join(outDir, 'stage3-summary.json')), false)
})

test('stage3-report CLI writes a new summary only for a real-shaped report (temp out-dir, repo untouched)', async (t) => {
  const dir = tmp(t, 'cairnline-s3-report-ok-'); const outDir = path.join(dir, 'out'); const s2 = path.join(dir, 'stage2.json'); const s3 = path.join(dir, 'stage3.json')
  const repoSummary = path.join(root, 'evals/benchmarks/m4/stage3-summary.json'); const beforeContent = fs.existsSync(repoSummary) ? fs.readFileSync(repoSummary, 'utf8') : null
  fs.writeFileSync(s2, JSON.stringify(syntheticStage2()), 'utf8'); fs.writeFileSync(s3, JSON.stringify(syntheticStage3()), 'utf8'); const logs = []
  const code = await reportCli(['--stage2', s2, '--stage3', s3, '--out-dir', outDir], { log: (...a) => logs.push(a.join(' ')), error: () => {} })
  assert.equal(code, 0, logs.join('\n'))
  assert.equal(fs.existsSync(repoSummary) ? fs.readFileSync(repoSummary, 'utf8') : null, beforeContent, 'unit test must not create or modify a repo summary')
  const summary = JSON.parse(fs.readFileSync(path.join(outDir, 'stage3-summary.json'), 'utf8'))
  assert.equal(summary.kind, 'm4-stage3-summary-v1'); assert.deepEqual(summary.categories.map((c) => c.id), ['parallel-conflict', 'restart-resume', 'code-repair'])
  assert.ok(fs.existsSync(path.join(outDir, 'stage3-report.md')))
})

test('stage3 retry classifier: only transport/timeout failures are transient, never a completed bad answer', () => {
  // Real failure observed on 2026-12-25: DeepSeek endpoint briefly unreachable -> exit 1, TRANSPORT.
  assert.equal(isTransientProviderFailure({ status: 1, timedOut: false, finalReasonKind: 'error', stderr: 'dsh: TRANSPORT: DeepSeek Messages transport failed' }), true)
  assert.equal(isTransientProviderFailure({ status: 1, timedOut: false, finalReasonKind: null, stderr: 'could not reach https://api.deepseek.com/models' }), true)
  assert.equal(isTransientProviderFailure({ status: null, timedOut: true, finalReasonKind: null, stderr: '' }), true)
  assert.equal(isTransientProviderFailure(undefined), false)
  // Not transient: model exited cleanly but produced wrong files (judged by external acceptance), or a non-provider crash.
  assert.equal(isTransientProviderFailure({ status: 0, timedOut: false, finalReasonKind: 'completed', stderr: '' }), false)
  assert.equal(isTransientProviderFailure({ status: 0, timedOut: false, finalReasonKind: 'error', stderr: 'TRANSPORT' }), false)
  assert.equal(isTransientProviderFailure({ status: 1, timedOut: false, finalReasonKind: 'error', stderr: 'syntax error in fixture' }), true, 'finalReasonKind=error is treated as transient provider error; retry is harmless')
  assert.equal(isTransientProviderFailure({ status: 2, timedOut: false, finalReasonKind: null, stderr: 'ENOENT: bug in harness' }), false)
})
