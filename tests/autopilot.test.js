// SPDX-License-Identifier: MIT
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MissionRuntime } from '../src/mission/runtime.js'
import { AutoPilot, detectLongTask, buildAutoPlan, buildAutoPilotInjection } from '../src/autopilot/auto-pilot.js'
import { AutoPilotRunner } from '../src/autopilot/auto-runner.js'
import { spawnSync } from 'node:child_process'

const userMsg = (text, id = 'u1') => ({ id, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] })
const promptText = (p) => Array.isArray(p) ? p.map((b) => b.text ?? '').join('\n') : String(p ?? '')
const tempDir = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cairnline-autopilot-')); t.after(() => { try { fs.rmSync(d, { recursive: true, force: true }) } catch {} }); return d }

test('detectLongTask separates ordinary short prompts from multi-step work', () => {
  assert.equal(detectLongTask('Reply with hello.').detected, false)
  assert.equal(detectLongTask('帮我把这个文件里的错别字改一下').detected, false)
  const long = detectLongTask('请端到端实现并测试这个阶段的多文件重构：先分析代码，再分批实现，最后运行完整测试并输出验收报告，直到完成。')
  assert.equal(long.detected, true); assert.ok(long.score >= 4)
  assert.equal(detectLongTask('Implement, test, refactor and verify this end-to-end migration until done; run the full checks and report evidence.').detected, true)
})

test('Auto-Pilot injection message is schema-complete (id + role=user) and ignores agent relay messages', (t) => {
  const msg = buildAutoPilotInjection('[Cairnline Auto-Pilot] notice', { idFactory: () => 'inject-1' })
  assert.equal(msg.id, 'inject-1'); assert.equal(msg.role, 'user'); assert.equal(msg.source.kind, 'cairnline-autopilot'); assert.deepEqual(msg.content, [{ type: 'text', text: '[Cairnline Auto-Pilot] notice' }])
  const dir = tempDir(t); const rt = new MissionRuntime({ file: path.join(dir, 'mission', 'events.jsonl') }); const ap = new AutoPilot({ dataDir: dir, runtime: rt, config: { mode: 'assist' }, idFactory: () => 'auto-should-not-create' })
  const relay = { id: 'relay-1', role: 'user', source: { kind: 'agent-message' }, content: [{ type: 'text', text: 'Agent agent-5 sent a message: please implement, test, refactor and verify this end-to-end migration until done.' }] }
  const res = ap.observe([relay], { sessionId: 's-relay' }); assert.equal(res.action, 'none'); assert.equal(rt.listMissions().length, 0)
})

test('buildAutoPlan produces a dependency-ordered analyze → implement → verify DAG', () => {
  const plan = buildAutoPlan('do the long task')
  assert.deepEqual(plan.tasks.map((x) => x.id), ['analyze', 'implement', 'verify'])
  assert.deepEqual(plan.tasks[0].deps, []); assert.deepEqual(plan.tasks[1].deps, ['analyze']); assert.deepEqual(plan.tasks[2].deps, ['implement'])
  assert.ok(plan.limits.tokensIn > 0)
})

test('AutoPilot assist auto-creates a planned mission and arms/starts only after confirmation', (t) => {
  const dir = tempDir(t); const rt = new MissionRuntime({ file: path.join(dir, 'mission', 'events.jsonl') }); let now = 1_800_000_000_000
  const ap = new AutoPilot({ dataDir: dir, runtime: rt, config: { mode: 'assist' }, clock: () => now, idFactory: () => 'auto-test-1' })
  const first = ap.observe([userMsg('请端到端实现并测试这个长任务的多文件重构，分批执行并自动验收，直到完成。')], { sessionId: 's1' })
  assert.equal(first.action, 'planned'); assert.equal(first.missionId, 'auto-test-1'); assert.match(first.notice, /确认执行/); assert.equal(rt.getMission('auto-test-1').status, 'draft')
  const duplicate = ap.observe([userMsg('请端到端实现并测试这个长任务的多文件重构，分批执行并自动验收，直到完成。')], { sessionId: 's1' }); assert.equal(duplicate.action, 'none')
  const other = ap.observe([userMsg('确认执行')], { sessionId: 'other' }); assert.equal(other.action, 'none')
  const confirm = ap.observe([userMsg('确认执行')], { sessionId: 's1' })
  assert.equal(confirm.action, 'started'); assert.equal(rt.getMission('auto-test-1').status, 'running'); assert.equal(ap.state.pending, null)
})

test('AutoPilot auto mode arms and starts immediately; off mode never creates missions', (t) => {
  const dir = tempDir(t); const rt = new MissionRuntime({ file: path.join(dir, 'mission', 'events.jsonl') }); const ap = new AutoPilot({ dataDir: dir, runtime: rt, config: { mode: 'auto' }, idFactory: () => 'auto-auto-1' })
  const r = ap.observe([userMsg('Implement, test, refactor and verify this end-to-end migration until done; run the full checks and report evidence.')], { sessionId: 's2' })
  assert.equal(r.action, 'auto-started'); assert.equal(rt.getMission('auto-auto-1').status, 'running')
  const rtOff = new MissionRuntime({ file: path.join(dir, 'mission2', 'events.jsonl') }); const off = new AutoPilot({ dataDir: path.join(dir, 'off'), runtime: rtOff, config: { mode: 'off' } })
  assert.equal(off.observe([userMsg('Implement, test and verify this long task until done.')], { sessionId: 's3' }).action, 'none'); assert.equal(rtOff.listMissions().length, 0)
})

test('AutoPilotRunner L2 drives ready DAG tasks through subagent worker and evaluator', async (t) => {
  const dir = tempDir(t); const rt = new MissionRuntime({ file: path.join(dir, 'mission', 'events.jsonl') }); const calls = []
  const subagents = { async startActivation(req) { calls.push(req); const isEvaluator = /independent Cairnline evaluator/.test(promptText(req.prompt)); return { childId: `child-${calls.length}`, result: Promise.resolve({ stopReason: 'completed', structured: isEvaluator ? { verdict: 'pass', evidence: [{ hash: 'evidence-1' }], reason: 'verified' } : { output: { text: 'implemented' }, handoff: null } }), async dispose() {} } } }
  rt.createMission({ id: 'l2', goal: 'do the long task' }); rt.acceptPlan('l2', { tasks: [{ id: 'a', goal: 'a', deps: [] }, { id: 'b', goal: 'b', deps: ['a'] }], expectedRevision: rt.getMission('l2').revision }); rt.armMission('l2', { expectedRevision: rt.getMission('l2').revision }); rt.startMission('l2', { expectedRevision: rt.getMission('l2').revision })
  const runner = new AutoPilotRunner({ runtime: rt, dataDir: dir, config: { concurrency: 2, maxSteps: 10, worktree: false }, subagentsProvider: () => subagents })
  const result = await runner.run('l2', { parent: { id: 'lead' } })
  assert.equal(result.workerRuns, 2); assert.equal(result.evaluations, 2); assert.equal(result.status, 'completed'); assert.equal(rt.listTasks('l2').every((x) => x.status === 'done'), true)
  assert.equal(calls.filter((c) => /Cairnline worker/.test(promptText(c.prompt))).length, 2); assert.equal(calls.filter((c) => /independent Cairnline evaluator/.test(promptText(c.prompt))).length, 2)
  assert.equal(runner.status().running.length, 0); assert.ok(runner.status().runs.some((r) => r.type === 'run.finished' && r.missionId === 'l2'))
})

test('AutoPilotRunner L2 binds each attempt to a worktree branch and integrates leaf changes', async (t) => {
  const repo = tempDir(t); const git = (...args) => { const r = spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd: repo, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout }; git('init'); git('add', '-A'); git('commit', '--allow-empty', '-m', 'init'); fs.writeFileSync(path.join(repo, 'base.txt'), 'base\n'); git('add', '.'); git('commit', '-m', 'base')
  const dir = tempDir(t); const rt = new MissionRuntime({ file: path.join(dir, 'mission', 'events.jsonl') }); const worktrees = []
  const subagents = { async startActivation(req) { if (/Cairnline worker/.test(promptText(req.prompt))) { worktrees.push(req.cwd); const m = promptText(req.prompt).match(/task ([a-z0-9-]+)/i); fs.writeFileSync(path.join(req.cwd, `file-${m?.[1] ?? 'x'}.txt`), `${m?.[1] ?? 'x'}\n`); return { childId: `w-${worktrees.length}`, result: Promise.resolve({ stopReason: 'completed', structured: { output: { text: 'done' } } }), async dispose() {} } } return { childId: 'eval', result: Promise.resolve({ stopReason: 'completed', structured: { verdict: 'pass', evidence: [{ hash: 'test:ok' }], reason: 'verified' } }), async dispose() {} } } }
  rt.createMission({ id: 'wt', goal: 'worktree test' }); rt.acceptPlan('wt', { tasks: [{ id: 'a', goal: 'a', deps: [] }, { id: 'b', goal: 'b', deps: ['a'] }], expectedRevision: rt.getMission('wt').revision }); rt.armMission('wt', { expectedRevision: rt.getMission('wt').revision }); rt.startMission('wt', { expectedRevision: rt.getMission('wt').revision })
  const runner = new AutoPilotRunner({ runtime: rt, dataDir: dir, repoDir: repo, config: { concurrency: 1, maxSteps: 10, worktree: true, targetBranch: 'cairnline/autopilot-test' }, subagentsProvider: () => subagents })
  const result = await runner.run('wt', { parent: { id: 'lead' } })
  assert.equal(result.workerRuns, 2); assert.equal(new Set(worktrees).size, 2, 'each attempt gets its own worktree cwd'); assert.equal(rt.listTasks('wt').every((x) => x.status === 'done'), true)
  const log = runner.status().runs; assert.ok(log.some((r) => r.type === 'worktree.created' && r.taskId === 'a')); assert.ok(log.some((r) => r.type === 'worktree.created' && r.taskId === 'b')); assert.ok(log.some((r) => r.type === 'run.finished'))
  const showA = spawnSync('git', ['show', 'cairnline/autopilot-test:file-a.txt'], { cwd: repo, encoding: 'utf8' }); const showB = spawnSync('git', ['show', 'cairnline/autopilot-test:file-b.txt'], { cwd: repo, encoding: 'utf8' }); assert.equal(showA.status, 0, showA.stderr); assert.equal(showB.status, 0, showB.stderr); assert.equal(showA.stdout.trim(), 'a'); assert.equal(showB.stdout.trim(), 'b')
})
