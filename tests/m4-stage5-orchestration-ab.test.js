// SPDX-License-Identifier: MIT
// ADR-0095: stage-5 same-budget orchestration A/B harness offline self-test.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { selfTest, verifySolution, DURATION_CASES, EXPR_CASES, SEMVER_VALID, SEMVER_INVALID, SEMVER_ORDER } from '../scripts/m4-stage5-orchestration-ab.mjs'
import { REPO_TASKS } from '../scripts/m4-stage5-repo-tasks.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

test('stage5 selfTest passes offline (reference solutions pass, partial/wrong fail, case tables present)', async () => {
  assert.ok(DURATION_CASES.length >= 45); assert.ok(EXPR_CASES.length >= 40); assert.ok(SEMVER_VALID.length + SEMVER_INVALID.length + SEMVER_ORDER.length >= 45)
  const r = await selfTest(); assert.equal(r.pass, true, JSON.stringify(r.checks.filter((c) => !c.pass)))
  assert.ok(r.checks.length >= 6)
})

test('stage5 verifier rejects missing solution and malformed module', async (t) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cairnline-s5-')); t.after(() => { try { fs.rmSync(d, { recursive: true, force: true }) } catch {} })
  for (const id of ['parse-duration', 'eval-expr', 'semver']) { const v = await verifySolution(d, id); assert.equal(v.pass, false); assert.match(v.failures[0], /not created/) }
  fs.writeFileSync(path.join(d, 'solution.mjs'), 'export const x = 1\n')
  assert.equal((await verifySolution(d, 'parse-duration')).pass, false)
  assert.equal((await verifySolution(d, 'eval-expr')).pass, false)
  assert.equal((await verifySolution(d, 'semver')).pass, false)
})

test('stage5 repo task seeds a buggy repository whose hidden contract tests reject it', async (t) => {
  const task = REPO_TASKS.find((x) => x.id === 'repo-interval'); assert.ok(task)
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cairnline-s5-repo-')); t.after(() => { try { fs.rmSync(d, { recursive: true, force: true }) } catch {} })
  assert.equal(fs.existsSync(path.join(d, 'src', 'interval-set.mjs')), false)
  task.setup(d)
  for (const f of ['README.md', 'src/interval-set.mjs', 'test/visible.test.mjs', 'package.json']) assert.ok(fs.existsSync(path.join(d, f)), f)
  const v = await task.verify(d); assert.equal(v.pass, false); assert.ok(v.failures.length > 0)
})

test('stage5 repo-bestofn seeds an earlier Cairnline snapshot whose hidden tests reject the missing implementation', async (t) => {
  const task = REPO_TASKS.find((x) => x.id === 'repo-bestofn'); assert.ok(task)
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cairnline-s5-bestofn-')); t.after(() => { try { fs.rmSync(d, { recursive: true, force: true }) } catch {} })
  task.setup(d)
  for (const f of ['TASK.md', 'src/mission/driver.js', 'src/autopilot/auto-runner.js', 'src/index.js']) assert.ok(fs.existsSync(path.join(d, f)), f)
  assert.equal(fs.existsSync(path.join(d, 'src', 'mission', 'best-of-n.js')), false)
  const v = await task.verify(d); assert.equal(v.pass, false); assert.ok(v.failures.some((x) => /best-of-n|ERR_MODULE_NOT_FOUND/.test(x)))
})

test('orchestration pilot baseline matches the canonical repo-bestofn report (no drift)', () => {
  const report = JSON.parse(fs.readFileSync(path.join(root, 'evals', 'reports', 'm4-stage5-repo-bestofn-ab.json'), 'utf8'))
  const baseline = JSON.parse(fs.readFileSync(path.join(root, 'evals', 'baselines', 'm4-orchestration-pilot.json'), 'utf8'))
  assert.equal(baseline.kind, 'm4-orchestration-pilot'); assert.equal(baseline.task.id, 'repo-bestofn'); assert.equal(baseline.repeatsPerArm, report.repeats)
  for (const arm of ['single-pass', 'verifier-retry', 'best-of-n']) {
    const a = baseline.arms[arm]; const r = report.arms[arm]
    assert.ok(a && r, arm)
    for (const k of ['passed', 'runs', 'successRate', 'meanModelCalls', 'totalTokensIn', 'totalTokensOut', 'totalCostMicros', 'costPerSolvedMicros', 'meanDurationMs']) assert.deepEqual(a[k], r[k], `${arm}.${k}`)
  }
  assert.equal(baseline.arms['single-pass'].passed, 0); assert.equal(baseline.arms['verifier-retry'].passed, 2); assert.equal(baseline.arms['best-of-n'].passed, 0)
})

test('stage5 repo-guard seeds an earlier Cairnline snapshot whose guard tests reject the unhardened implementation', async (t) => {
  const task = REPO_TASKS.find((x) => x.id === 'repo-guard'); assert.ok(task)
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cairnline-s5-guard-')); t.after(() => { try { fs.rmSync(d, { recursive: true, force: true }) } catch {} })
  task.setup(d)
  for (const f of ['TASK.md', 'src/policy/sensitive-files.js', 'src/policy/engine.js', 'src/index.js']) assert.ok(fs.existsSync(path.join(d, f)), f)
  const v = await task.verify(d); assert.equal(v.pass, false); assert.ok(v.failures.length > 0)
})

test('orchestration guard pilot baseline matches the canonical repo-guard report (no drift)', () => {
  const report = JSON.parse(fs.readFileSync(path.join(root, 'evals', 'reports', 'm4-stage5-repo-guard-ab.json'), 'utf8'))
  const baseline = JSON.parse(fs.readFileSync(path.join(root, 'evals', 'baselines', 'm4-orchestration-guard-pilot.json'), 'utf8'))
  assert.equal(baseline.kind, 'm4-orchestration-guard-pilot'); assert.equal(baseline.task.id, 'repo-guard'); assert.equal(baseline.repeatsPerArm, report.repeats)
  for (const arm of ['single-pass', 'verifier-retry', 'best-of-n']) {
    const a = baseline.arms[arm]; const r = report.arms[arm]; assert.ok(a && r, arm)
    for (const k of ['passed', 'runs', 'successRate', 'meanModelCalls', 'totalTokensIn', 'totalTokensOut', 'totalCostMicros', 'costPerSolvedMicros', 'meanDurationMs']) assert.deepEqual(a[k], r[k], `${arm}.${k}`)
  }
  assert.equal(baseline.arms['single-pass'].passed, 0); assert.equal(baseline.arms['verifier-retry'].passed, 2); assert.equal(baseline.arms['best-of-n'].passed, 0)
  const retries = report.runs.filter((r) => r.arm === 'verifier-retry'); assert.ok(retries.every((r) => r.retries === 1 && r.feedbackDeliveries === 1 && r.modelCalls === 2))
})

test('stage5 CLI is fail-closed without DEEPSEEK_API_KEY and --self-test exits 0', () => {
  const script = path.join(root, 'scripts', 'm4-stage5-orchestration-ab.mjs')
  const env = { ...process.env }; delete env.DEEPSEEK_API_KEY
  const r = spawnSync(process.execPath, [script], { cwd: root, env, encoding: 'utf8', timeout: 30000 })
  if (r.error?.code === 'EPERM') return // sandbox blocks spawn
  assert.equal(r.status, 2, r.stderr); assert.match(r.stderr, /DEEPSEEK_API_KEY missing/)
  const st = spawnSync(process.execPath, [script, '--self-test'], { cwd: root, env, encoding: 'utf8', timeout: 30000 })
  assert.equal(st.status, 0, st.stderr); assert.match(st.stdout, /self-test PASS \(6\/6\)/)
})
