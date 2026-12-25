// SPDX-License-Identifier: MIT
// ADR-0093: adaptive orchestration routing — single-pass for simple/memory-only
// prompts, mission for long/retrying tasks, best-of-n only when verifiable.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { decideOrchestration, detectLongTask } from '../src/orchestration/policy.js'
import { AutoPilot } from '../src/autopilot/auto-pilot.js'
import { MissionRuntime } from '../src/mission/runtime.js'

const userMsg = (text, id = 'u1') => ({ id, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] })
const tempDir = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cairnline-routing-')); t.after(() => { try { fs.rmSync(d, { recursive: true, force: true }) } catch {} }); return d }

test('routing keeps simple prompts single-pass with no orchestration tax', () => {
  for (const prompt of ['Reply with hello.', '帮我把这个文件里的错别字改一下', 'Create a file named answer.txt containing exactly 42 followed by a newline. Then reply with one word: done.']) {
    const r = decideOrchestration({ prompt })
    assert.equal(r.mode, 'single-pass', prompt)
    assert.equal(r.candidates, 1)
    assert.equal(r.needsMemory, false)
    assert.equal(r.signals.detected, false)
    assert.ok(r.reasons.includes('below-orchestration-threshold'))
  }
})

test('memory-only recall stays single-pass but flags the memory seam', () => {
  const r = decideOrchestration({ prompt: 'What did we decide about the release code in our previous session? Recall it.' })
  assert.equal(r.mode, 'single-pass'); assert.equal(r.needsMemory, true); assert.ok(r.reasons.includes('memory-signal'))
  const zh = decideOrchestration({ prompt: '回忆一下上次会话我们关于发布代码的结论。' })
  assert.equal(zh.mode, 'single-pass'); assert.equal(zh.needsMemory, true)
})

test('verifiable complex work routes to best-of-n with bounded candidates', () => {
  const prompt = 'Implement a new feature across 4 files under src/, add unit tests, run the full test suite, and report evidence.'
  const r = decideOrchestration({ prompt })
  assert.equal(r.mode, 'best-of-n'); assert.equal(r.candidates, 3); assert.equal(r.signals.verifiable, true); assert.equal(r.signals.multiFile, true); assert.ok(r.reasons.includes('verifiable-and-complex'))
  assert.equal(decideOrchestration({ prompt, candidates: 99 }).candidates, 5)
  assert.equal(decideOrchestration({ prompt, candidates: 1 }).candidates, 2)
  assert.equal(decideOrchestration({ prompt, budget: { maxCandidates: 2 } }).candidates, 2)
  // Files passed programmatically also count as multi-file evidence.
  const byFiles = decideOrchestration({ prompt: 'Run the tests for these modules.', files: ['a.js', 'b.js', 'c.js', 'd.js'] })
  assert.equal(byFiles.mode, 'best-of-n'); assert.equal(byFiles.signals.fileCount, 4)
})

test('long multi-stage work without a verifier routes to mission', () => {
  const prompt = '从头到尾持续做完这个多阶段的多模块迁移：先分析现状，再分批实现，直到完成。'
  assert.equal(detectLongTask(prompt).detected, true)
  const r = decideOrchestration({ prompt })
  assert.equal(r.mode, 'mission'); assert.equal(r.candidates, 1); assert.equal(r.signals.detected, true); assert.equal(r.signals.verifiable, false)
  // An explicit orchestration request is also enough for mission.
  assert.equal(decideOrchestration({ prompt: 'Use workflow orchestration for this task.' }).mode, 'mission')
})

test('prior failed attempts escalate verifiable tasks into a verifier-guided mission retry', () => {
  const prompt = 'Fix the failing unit test in src/a.js'
  const fresh = decideOrchestration({ prompt })
  assert.equal(fresh.mode, 'single-pass', 'a short single-file fix with a test hint is not worth a mission on the first try')
  const retry = decideOrchestration({ prompt, failedAttempts: 1 })
  assert.equal(retry.mode, 'mission'); assert.equal(retry.retrying, true); assert.ok(retry.reasons.includes('verifier-guided-retry'))
})

test('budget block downgrades to single-pass; explicit mode overrides routing', () => {
  const hard = 'Implement and verify a multi-file migration across 3 files with the full test suite and report evidence.'
  const blocked = decideOrchestration({ prompt: hard, budget: { allowOrchestration: false } })
  assert.equal(blocked.mode, 'single-pass'); assert.equal(blocked.downgraded, true); assert.equal(blocked.budgetBlocked, true)
  const zero = decideOrchestration({ prompt: hard, budget: { remainingCostMicros: 0 } })
  assert.equal(zero.mode, 'single-pass'); assert.equal(zero.downgraded, true)
  assert.equal(decideOrchestration({ prompt: hard, explicit: 'mission' }).mode, 'mission')
  assert.equal(decideOrchestration({ prompt: 'Reply with hello.', explicit: 'best-of-n', candidates: 4 }).mode, 'best-of-n')
})

test('AutoPilot v2 uses routing: simple and memory-only prompts create no mission; long/verifiable prompts do', (t) => {
  const dir = tempDir(t); const rt = new MissionRuntime({ file: path.join(dir, 'mission', 'events.jsonl') })
  let n = 0; const ap = new AutoPilot({ dataDir: dir, runtime: rt, config: { mode: 'assist' }, idFactory: () => `auto-routing-${++n}` })
  const simple = ap.observe([userMsg('Reply with hello.')], { sessionId: 's-simple' })
  assert.equal(simple.action, 'none'); assert.equal(simple.routing.mode, 'single-pass'); assert.equal(rt.listMissions().length, 0)
  const memory = ap.observe([userMsg('What did we decide about the release code in our previous session? Recall it.', 'u2')], { sessionId: 's-mem' })
  assert.equal(memory.action, 'none'); assert.equal(memory.routing.mode, 'single-pass'); assert.equal(memory.routing.needsMemory, true); assert.equal(rt.listMissions().length, 0)

  const long = ap.observe([userMsg('请从头到尾持续做完这个多阶段的多模块迁移：先分析现状，再分批实现，直到完成。', 'u3')], { sessionId: 's-long' })
  assert.equal(long.action, 'planned'); assert.equal(long.routing.mode, 'mission'); assert.match(long.notice, /Routing: mission/); assert.equal(rt.listMissions().length, 1)
  const m1 = rt.getMission(long.missionId); assert.equal(m1.status, 'draft')
  const confirm = ap.observe([userMsg('确认执行', 'u3-confirm')], { sessionId: 's-long' })
  assert.equal(confirm.action, 'started'); assert.equal(rt.getMission(long.missionId).status, 'running'); assert.equal(ap.state.pending, null)

  const verifiable = ap.observe([userMsg('Implement a new feature across 4 files under src/, add unit tests, run the full test suite, and report evidence.', 'u4')], { sessionId: 's-verify' })
  assert.equal(verifiable.action, 'planned'); assert.equal(verifiable.routing.mode, 'best-of-n'); assert.equal(verifiable.routing.candidates, 3); assert.match(verifiable.notice, /Routing: best-of-n \(candidates=3\)/)
})
