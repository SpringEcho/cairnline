// SPDX-License-Identifier: MIT
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MissionRuntime } from '../src/mission/runtime.js'
import { AutoPilot, detectLongTask, buildAutoPlan } from '../src/autopilot/auto-pilot.js'
import { AutoPilotRunner } from '../src/autopilot/auto-runner.js'

const userMsg = (text, id = 'u1') => ({ id, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] })
const tempDir = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cairnline-autopilot-')); t.after(() => { try { fs.rmSync(d, { recursive: true, force: true }) } catch {} }); return d }

test('detectLongTask separates ordinary short prompts from multi-step work', () => {
  assert.equal(detectLongTask('Reply with hello.').detected, false)
  assert.equal(detectLongTask('帮我把这个文件里的错别字改一下').detected, false)
  const long = detectLongTask('请端到端实现并测试这个阶段的多文件重构：先分析代码，再分批实现，最后运行完整测试并输出验收报告，直到完成。')
  assert.equal(long.detected, true); assert.ok(long.score >= 4)
  assert.equal(detectLongTask('Implement, test, refactor and verify this end-to-end migration until done; run the full checks and report evidence.').detected, true)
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
  const subagents = { async startActivation(req) { calls.push(req); const isEvaluator = /independent Cairnline evaluator/.test(req.prompt); return { childId: `child-${calls.length}`, result: Promise.resolve({ stopReason: 'completed', structured: isEvaluator ? { verdict: 'pass', evidence: [{ hash: 'evidence-1' }], reason: 'verified' } : { output: { text: 'implemented' }, handoff: null } }), async dispose() {} } } }
  rt.createMission({ id: 'l2', goal: 'do the long task' }); rt.acceptPlan('l2', { tasks: [{ id: 'a', goal: 'a', deps: [] }, { id: 'b', goal: 'b', deps: ['a'] }], expectedRevision: rt.getMission('l2').revision }); rt.armMission('l2', { expectedRevision: rt.getMission('l2').revision }); rt.startMission('l2', { expectedRevision: rt.getMission('l2').revision })
  const runner = new AutoPilotRunner({ runtime: rt, dataDir: dir, config: { concurrency: 2, maxSteps: 10 }, subagentsProvider: () => subagents })
  const result = await runner.run('l2', { parent: { id: 'lead' } })
  assert.equal(result.workerRuns, 2); assert.equal(result.evaluations, 2); assert.equal(result.status, 'completed'); assert.equal(rt.listTasks('l2').every((x) => x.status === 'done'), true)
  assert.equal(calls.filter((c) => /Cairnline worker/.test(c.prompt)).length, 2); assert.equal(calls.filter((c) => /independent Cairnline evaluator/.test(c.prompt)).length, 2)
  assert.equal(runner.status().running.length, 0); assert.ok(runner.status().runs.some((r) => r.type === 'run.finished' && r.missionId === 'l2'))
})
