// SPDX-License-Identifier: MIT
// M2 structured compaction digest tests (ADR-0029).
import test from 'node:test'
import assert from 'node:assert/strict'
import { buildStructuredCompaction, buildMissionCompaction } from '../src/mission/structured-compactor.js'
import { MissionRuntime } from '../src/mission/runtime.js'

test('buildStructuredCompaction renders structured sections, machine facts, unique evidence refs and verbatim tail deterministically', () => {
  const input = {
    mission: { id: 'm1', goal: 'Ship feature', status: 'running', revision: 3, planVersion: 1, blockedReason: null },
    tasks: [{ id: 'a', goal: 'design', status: 'done', attemptCount: 1 }, { id: 'b', goal: 'implement', status: 'running', attemptCount: 2 }],
    attempts: [{ id: 'at1', taskId: 'a', epoch: 1, status: 'settled', workerId: 'w1' }, { id: 'at2', taskId: 'b', epoch: 2, status: 'active', workerId: 'w2' }],
    evaluations: [{ taskId: 'a', attemptId: 'at1', verdict: 'pass', reason: 'tests green', evidence: [{ hash: 'sha256:aaa' }, { hash: 'sha256:bbb' }, { hash: 'sha256:aaa' }] }],
    evidenceRefs: ['sha256:ccc', 'sha256:aaa'],
    constraints: ['no network'], decisions: ['use deterministic adapter'], completed: [], pending: [],
    filesAndCommands: ['src/a.js modified', 'npm test -> 12 passed'], nextSteps: ['finish task b'], pitfalls: ['Windows path quoting'],
    workspace: '2 files changed, 10 insertions(+)', tests: '12 passed, 0 failed', budget: 'remaining tokensIn 500',
    tailMessages: [{ role: 'user', content: 'recent question' }, { role: 'assistant', content: 'recent answer' }], keepTail: 2, maxTokens: 5000,
  }
  const result = buildStructuredCompaction(input)
  const again = buildStructuredCompaction(input)
  assert.equal(result.summary, again.summary, 'same input is deterministic')
  for (const heading of ['[Structured compaction]', 'Goal: Ship feature', 'Mission state: m1 status=running', 'Constraints:', 'Completed:', 'Pending:', 'Decisions and reasons:', 'Files and command status:', 'Machine-derived facts:', 'Evidence references:', 'Next steps:', 'Pitfalls:', 'Recent tail (verbatim):']) {
    assert.ok(result.summary.includes(heading), `missing ${heading}`)
  }
  assert.ok(result.summary.includes('tasks: a:done@1, b:running@2'))
  assert.ok(result.summary.includes('at1:a:e1:settled:w1')); assert.ok(result.summary.includes('workspace: 2 files changed'))
  assert.ok(result.summary.includes('tests: 12 passed')); assert.ok(result.summary.includes('budget: remaining tokensIn 500'))
  assert.deepEqual(result.evidenceRefs.sort(), ['sha256:aaa', 'sha256:bbb', 'sha256:ccc'])
  assert.deepEqual(result.retainedTail, ['user: recent question', 'assistant: recent answer'])
  assert.ok(result.summary.includes('Recent tail (verbatim):\nuser: recent question\nassistant: recent answer'))
  assert.equal(result.overBudget, false); assert.equal(result.maxTokens, 5000); assert.ok(result.tokensAfter > 0)
  assert.ok(result.includedSections.includes('evidenceRefs')); assert.ok(result.stablePrefix.includes('Goal: Ship feature')); assert.ok(result.volatileSuffix.includes('recent answer'))
  assert.deepEqual(result.omittedSections, [])
})

test('buildStructuredCompaction respects maxTokens by omitting optional narrative sections while keeping mandatory facts, evidence and verbatim tail', () => {
  const tail = [{ role: 'user', content: 'short tail' }]
  const result = buildStructuredCompaction({
    mission: { id: 'm2', goal: 'Compact', status: 'running' }, tasks: [], attempts: [], evaluations: [{ verdict: 'pass', evidence: [{ hash: 'sha256:' + 'a'.repeat(64) }] }],
    filesAndCommands: Array.from({ length: 200 }, (_, i) => `command-${i}: ${'x'.repeat(20)}`), nextSteps: ['step '.repeat(50)],
    constraints: ['keep evidence'], tailMessages: tail, keepTail: 1, maxTokens: 140,
  })
  assert.equal(result.overBudget, false)
  assert.ok(result.tokensAfter <= 140, `tokensAfter=${result.tokensAfter}`)
  assert.ok(result.savedTokens > 0)
  assert.ok(result.omittedSections.includes('files'), 'huge filesAndCommands section should be omitted')
  assert.ok(result.includedSections.includes('evidenceRefs')); assert.ok(result.includedSections.includes('tail')); assert.ok(result.includedSections.includes('machineFacts'))
  assert.ok(result.summary.includes('Recent tail (verbatim):\nuser: short tail')); assert.ok(result.summary.includes('sha256:' + 'a'.repeat(64)))
  assert.ok(!result.summary.includes('command-199'), 'omitted section content must not leak into summary')
})

test('keepTail retains only newest whole tail messages verbatim and keepTail=0 omits tail', () => {
  const messages = ['one', 'two', 'three', 'four'].map((text, i) => ({ role: i % 2 ? 'assistant' : 'user', content: text }))
  const two = buildStructuredCompaction({ mission: { id: 'm', status: 'running' }, tailMessages: messages, keepTail: 2, maxTokens: 1000 })
  assert.deepEqual(two.retainedTail, ['user: three', 'assistant: four'])
  assert.ok(!two.summary.includes('one\n') && !two.summary.includes('two\n'))
  const none = buildStructuredCompaction({ mission: { id: 'm', status: 'running' }, tailMessages: messages, keepTail: 0, maxTokens: 1000 })
  assert.deepEqual(none.retainedTail, []); assert.ok(none.omittedSections.includes('tail')); assert.ok(!none.summary.includes('Recent tail'))
})

test('buildMissionCompaction gathers runtime state and evaluation evidence refs without mutating the mission', () => {
  const rt = new MissionRuntime({ clock: () => 1_000_000 })
  rt.createMission({ id: 'm1', goal: 'runtime digest' }); rt.acceptPlan('m1', { tasks: [{ id: 'a', goal: 'work', maxAttempts: 1 }] })
  rt.armMission('m1', { expectedRevision: rt.getMission('m1').revision }); rt.startMission('m1', { expectedRevision: rt.getMission('m1').revision })
  const attempt = rt.claimTask('a', { workerId: 'w', sessionId: 's' }); rt.submitAttempt(attempt.id, { epoch: attempt.epoch, output: { ok: true } })
  rt.recordEvaluation('a', { attemptId: attempt.id, epoch: attempt.epoch, verdict: 'pass', evidence: [{ hash: 'sha256:feed' }] })
  const revisionBefore = rt.getMission('m1').revision
  const digest = buildMissionCompaction(rt, 'm1', { maxTokens: 4000, keepTail: 1, tailMessages: [{ role: 'user', content: 'latest note' }] })
  assert.equal(rt.getMission('m1').revision, revisionBefore)
  assert.ok(digest.summary.includes('Mission state: m1 status=completed'))
  assert.ok(digest.summary.includes('Completed:\n- a: work'))
  assert.ok(digest.summary.includes('a:done@1'))
  assert.ok(digest.summary.includes('pass'))
  assert.deepEqual(digest.evidenceRefs, ['sha256:feed'])
  assert.deepEqual(digest.retainedTail, ['user: latest note'])
  assert.equal(buildMissionCompaction(rt, 'missing'), null)
})
