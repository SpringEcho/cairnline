// SPDX-License-Identifier: MIT
// ADR-0084: fencing epoch enforcement on every worker/attempt-driven state
// change and JSONL append. One canonical code: FENCING_REJECTED.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MissionRuntime, FENCING_REJECTED } from '../src/mission/runtime.js'

function tempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `cairnline-fencing-${prefix}-`))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

function readEvents(file) {
  const text = fs.readFileSync(file, 'utf8')
  return text.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line))
}

function startMission(rt, { id = 'm1', tasks = [{ id: 'a', goal: 'work', maxAttempts: 2 }] } = {}) {
  rt.createMission({ id, goal: 'fencing' })
  rt.acceptPlan(id, { tasks })
  rt.armMission(id, { expectedRevision: rt.getMission(id).revision })
  rt.startMission(id, { expectedRevision: rt.getMission(id).revision })
}

const isFence = (reason) => (e) => {
  assert.equal(e.code, FENCING_REJECTED)
  assert.equal(e.code, 'FENCING_REJECTED')
  if (reason) assert.equal(e.reason, reason)
  return true
}

test('current epoch is accepted on every worker-driven write and attempt-scoped events record epoch/attemptId', (t) => {
  const dir = tempDir(t, 'accept')
  const file = path.join(dir, 'events.jsonl')
  const rt = new MissionRuntime({ file, clock: () => 1000 })
  startMission(rt)
  const att = rt.claimTask('a', { workerId: 'w', sessionId: 's' })
  assert.equal(att.epoch, 1)
  rt.heartbeat(att.id, { epoch: 1, extendMs: 5000 })
  // Adapter-compatible bind without epoch is still allowed for the CURRENT attempt.
  rt.bindAttemptSession(att.id, 'child-1')
  rt.submitAttempt(att.id, { epoch: 1, output: { ok: true } })
  rt.recordEvaluation('a', { attemptId: att.id, epoch: 1, verdict: 'pass', evidence: [{ hash: 'sha256:ok' }] })
  assert.equal(rt.getMission('m1').status, 'completed')
  assert.equal(rt.getAttempt(att.id).status, 'settled')
  rt.close()

  const events = readEvents(file)
  const scoped = events.filter((e) => ['attempt.started', 'attempt.heartbeat', 'attempt.session_bound', 'attempt.submitted', 'task.verifying', 'evaluation.recorded'].includes(e.type))
  assert.deepEqual(scoped.map((e) => e.type), ['attempt.started', 'attempt.heartbeat', 'attempt.session_bound', 'attempt.submitted', 'task.verifying', 'evaluation.recorded'])
  for (const e of scoped) {
    assert.equal(e.data.epoch, 1, `${e.type} must carry the attempt epoch`)
    assert.equal(e.data.attemptId, att.id, `${e.type} must carry attemptId`)
  }
})

test('stale, mismatched or missing epochs are rejected without touching state or the JSONL log', (t) => {
  const dir = tempDir(t, 'reject')
  const file = path.join(dir, 'events.jsonl')
  const rt = new MissionRuntime({ file, clock: () => 1000 })
  startMission(rt)
  const att = rt.claimTask('a', { workerId: 'w' })
  const bytesBefore = fs.readFileSync(file, 'utf8')
  const stateBefore = rt.getState('m1')
  const eventsBefore = readEvents(file).length

  // Wrong epoch token / missing token on every worker-driven entry point.
  assert.throws(() => rt.heartbeat(att.id, { epoch: 2 }), isFence('epoch-mismatch'))
  assert.throws(() => rt.heartbeat(att.id, {}), isFence('missing-epoch'))
  assert.throws(() => rt.submitAttempt(att.id, { epoch: 2 }), isFence('epoch-mismatch'))
  assert.throws(() => rt.submitAttempt(att.id, { epoch: 0 }), isFence('epoch-mismatch'))
  assert.throws(() => rt.submitAttempt(att.id, {}), isFence('missing-epoch'))
  assert.throws(() => rt.failAttempt(att.id, { epoch: 9, retryable: true }), isFence('epoch-mismatch'))
  assert.throws(() => rt.failAttempt(att.id, {}), isFence('missing-epoch'))
  assert.throws(() => rt.bindAttemptSession(att.id, 'child-x', { epoch: 2 }), isFence('epoch-mismatch'))
  assert.throws(() => rt.recordEvaluation('a', { attemptId: att.id, epoch: 2, verdict: 'pass', evidence: [{ hash: 'h' }] }), isFence('epoch-mismatch'))
  assert.throws(() => rt.recordEvaluation('a', { attemptId: att.id, verdict: 'pass', evidence: [{ hash: 'h' }] }), isFence('missing-epoch'))

  // Structured error payload.
  try {
    rt.submitAttempt(att.id, { epoch: 7 })
    assert.fail('expected FENCING_REJECTED')
  } catch (error) {
    assert.equal(error.code, 'FENCING_REJECTED')
    assert.equal(error.reason, 'epoch-mismatch')
    assert.equal(error.attemptId, att.id)
    assert.equal(error.taskId, 'a')
    assert.equal(error.missionId, 'm1')
    assert.equal(error.suppliedEpoch, 7)
    assert.equal(error.currentEpoch, 1)
    assert.equal(error.latestEpoch, 1)
  }

  assert.equal(fs.readFileSync(file, 'utf8'), bytesBefore, 'rejected writes must not append to the JSONL log')
  assert.equal(readEvents(file).length, eventsBefore)
  assert.deepEqual(rt.getState('m1'), stateBefore, 'rejected writes must not mutate projected state')
  assert.equal(rt.getAttempt(att.id).status, 'active')
  assert.equal(rt.listTasks('m1')[0].status, 'running')
  rt.close()
})

test('stale worker from an older epoch cannot complete, fail, heartbeat, bind or evaluate after a retry', (t) => {
  const dir = tempDir(t, 'stale-worker')
  const file = path.join(dir, 'events.jsonl')
  const rt = new MissionRuntime({ file, clock: () => 1000 })
  startMission(rt)
  const old = rt.claimTask('a', { workerId: 'w-old', sessionId: 's-old' })
  rt.submitAttempt(old.id, { epoch: old.epoch })
  rt.recordEvaluation('a', { attemptId: old.id, epoch: 1, verdict: 'fail', reason: 'first try' })
  assert.equal(rt.listTasks('m1')[0].status, 'ready')
  const fresh = rt.claimTask('a', { workerId: 'w-new', sessionId: 's-new' })
  assert.equal(fresh.epoch, 2)
  assert.equal(rt.listTasks('m1')[0].attemptCount, 2)

  const bytesBefore = fs.readFileSync(file, 'utf8')
  const stateBefore = rt.getState('m1')
  // Old worker replays with its original (now stale) token, or tries to guess the new one.
  assert.throws(() => rt.submitAttempt(old.id, { epoch: 1, output: { late: true } }), isFence('stale-attempt'))
  assert.throws(() => rt.submitAttempt(old.id, { epoch: 2 }), isFence('epoch-mismatch'))
  assert.throws(() => rt.failAttempt(old.id, { epoch: 1, reason: 'late failure' }), isFence('stale-attempt'))
  assert.throws(() => rt.heartbeat(old.id, { epoch: 1 }), isFence('stale-attempt'))
  assert.throws(() => rt.bindAttemptSession(old.id, 'child-stale'), isFence('stale-attempt'))
  assert.throws(() => rt.bindAttemptSession(old.id, 'child-stale', { epoch: 1 }), isFence('stale-attempt'))
  assert.throws(() => rt.recordEvaluation('a', { attemptId: old.id, epoch: 1, verdict: 'pass', evidence: [{ hash: 'h' }] }), isFence('stale-attempt'))
  assert.equal(fs.readFileSync(file, 'utf8'), bytesBefore, 'stale worker must not append any event')
  assert.deepEqual(rt.getState('m1'), stateBefore, 'stale worker must not change task/attempt state')
  assert.equal(rt.getAttempt(fresh.id).status, 'active')
  assert.equal(rt.listTasks('m1')[0].status, 'running')

  // The current epoch continues normally and completes the task.
  rt.heartbeat(fresh.id, { epoch: 2 })
  rt.submitAttempt(fresh.id, { epoch: 2, output: { ok: true } })
  rt.recordEvaluation('a', { attemptId: fresh.id, epoch: 2, verdict: 'pass', evidence: [{ hash: 'sha256:fresh' }] })
  assert.equal(rt.getMission('m1').status, 'completed')
  // Even after completion the stale attempt is fenced (not merely "not active").
  const bytesDone = fs.readFileSync(file, 'utf8')
  assert.throws(() => rt.submitAttempt(old.id, { epoch: 1, output: { veryLate: true } }), isFence('stale-attempt'))
  assert.equal(fs.readFileSync(file, 'utf8'), bytesDone)
  rt.close()
})

test('recoverOrphans orphans the expired attempt, then the new epoch continues while the old worker stays fenced', (t) => {
  const dir = tempDir(t, 'recover')
  const file = path.join(dir, 'events.jsonl')
  let now = 5_000_000
  const rt = new MissionRuntime({ file, clock: () => now, leaseTtlMs: 1000 })
  startMission(rt)
  const old = rt.claimTask('a', { workerId: 'w-old', sessionId: 's-old' })
  assert.equal(old.epoch, 1)
  now += 1001
  const recovery = rt.recoverOrphans({ now })
  assert.equal(recovery.recovered, 1)
  assert.deepEqual(recovery.attemptIds, [old.id])
  assert.equal(rt.getAttempt(old.id).status, 'orphaned')
  assert.equal(rt.listTasks('m1')[0].status, 'ready')
  // Orphaned but no newer epoch yet: epoch still matches, status fence rejects (no state change).
  const bytesOrphaned = fs.readFileSync(file, 'utf8')
  assert.throws(() => rt.submitAttempt(old.id, { epoch: 1, output: { late: true } }), (e) => e.code === 'ATTEMPT_NOT_ACTIVE')
  assert.throws(() => rt.heartbeat(old.id, { epoch: 1 }), (e) => e.code === 'ATTEMPT_NOT_ACTIVE')
  assert.equal(fs.readFileSync(file, 'utf8'), bytesOrphaned)

  const fresh = rt.claimTask('a', { workerId: 'w-new', sessionId: 's-new' })
  assert.equal(fresh.epoch, 2)
  const eventsAfterClaim = readEvents(file).length
  assert.throws(() => rt.submitAttempt(old.id, { epoch: 1, output: { late: true } }), isFence('stale-attempt'))
  assert.throws(() => rt.failAttempt(old.id, { epoch: 1, retryable: false }), isFence('stale-attempt'))
  assert.throws(() => rt.heartbeat(old.id, { epoch: 1 }), isFence('stale-attempt'))
  assert.throws(() => rt.recordEvaluation('a', { attemptId: old.id, epoch: 1, verdict: 'pass', evidence: [{ hash: 'h' }] }), isFence('stale-attempt'))
  assert.equal(readEvents(file).length, eventsAfterClaim, 'stale worker appended nothing after recovery')

  rt.submitAttempt(fresh.id, { epoch: 2, output: { recovered: true } })
  rt.recordEvaluation('a', { attemptId: fresh.id, epoch: 2, verdict: 'pass', evidence: [{ hash: 'sha256:recovered' }] })
  assert.equal(rt.getMission('m1').status, 'completed')
  const freshEvents = readEvents(file).filter((e) => e.data?.attemptId === fresh.id)
  assert.ok(freshEvents.length >= 3)
  assert.ok(freshEvents.every((e) => e.data.epoch === 2))
  assert.throws(() => rt.submitAttempt(old.id, { epoch: 1 }), isFence('stale-attempt'))
  rt.close()

  // Reopen (same pid, inherits/re-takes the lock lazily): replay keeps the same history.
  const reopened = new MissionRuntime({ file, clock: () => now })
  assert.equal(reopened.getMission('m1').status, 'completed')
  assert.equal(reopened.getAttempt(old.id).status, 'orphaned')
  assert.equal(reopened.getAttempt(fresh.id).status, 'settled')
  assert.equal(reopened.listTasks('m1')[0].attemptCount, 2)
  reopened.close()
})

test('direct log.append of attempt-scoped events is fenced at the shared JSONL guard', (t) => {
  const dir = tempDir(t, 'direct-log')
  const file = path.join(dir, 'events.jsonl')
  const rt = new MissionRuntime({ file, clock: () => 1000 })
  startMission(rt)
  const old = rt.claimTask('a', { workerId: 'w' })
  rt.submitAttempt(old.id, { epoch: 1 })
  rt.recordEvaluation('a', { attemptId: old.id, epoch: 1, verdict: 'fail' })
  const fresh = rt.claimTask('a', { workerId: 'w2' })
  assert.equal(fresh.epoch, 2)
  const bytesBefore = fs.readFileSync(file, 'utf8')

  // Bypassing the runtime methods still goes through the log write guard.
  assert.throws(() => rt.log.append('attempt.submitted', { attemptId: old.id, missionId: 'm1', taskId: 'a', epoch: 1, output: null, checkpoint: null, handoff: null, at: 1 }), isFence('stale-attempt'))
  assert.throws(() => rt.log.append('attempt.failed', { attemptId: fresh.id, missionId: 'm1', taskId: 'a', epoch: 1, reason: 'spoof', retryable: true, at: 1 }), isFence('epoch-mismatch'))
  assert.throws(() => rt.log.append('attempt.heartbeat', { attemptId: fresh.id, missionId: 'm1', taskId: 'a', leaseExpiresAt: 1, at: 1 }), isFence('missing-epoch'))
  assert.throws(() => rt.log.append('evaluation.recorded', { evaluationId: 'e1', missionId: 'm1', taskId: 'a', attemptId: old.id, epoch: 1, verdict: 'pass', evidence: [{ hash: 'h' }], at: 1 }), isFence('stale-attempt'))
  assert.throws(() => rt.log.append('attempt.started', { attemptId: 'att_spoof', missionId: 'm1', taskId: 'a', workerId: 'w', epoch: 2, leaseExpiresAt: 1, at: 1 }), isFence('stale-attempt'))
  assert.throws(() => rt.log.append('attempt.submitted', { attemptId: fresh.id, missionId: 'm1', taskId: 'other-task', epoch: 2, output: null, at: 1 }), isFence('task-mismatch'))
  assert.throws(() => rt.log.append('attempt.submitted', { attemptId: 'att_missing', missionId: 'm1', taskId: 'a', epoch: 1, output: null, at: 1 }), isFence('unknown-attempt'))
  assert.equal(fs.readFileSync(file, 'utf8'), bytesBefore, 'fenced direct appends must not write bytes')

  // The current attempt's real epoch still works through the normal API.
  rt.submitAttempt(fresh.id, { epoch: 2 })
  rt.recordEvaluation('a', { attemptId: fresh.id, epoch: 2, verdict: 'pass', evidence: [{ hash: 'sha256:ok' }] })
  assert.equal(rt.getMission('m1').status, 'completed')
  rt.close()
})

test('legacy logs without epoch fields replay unchanged; readOnly views cannot write', (t) => {
  const dir = tempDir(t, 'legacy')
  const file = path.join(dir, 'events.jsonl')
  const legacy = [
    ['mission.created', { missionId: 'legacy', goal: 'old log', createdBy: null, at: 1000 }],
    ['plan.accepted', { missionId: 'legacy', planVersion: 1, at: 1000, tasks: [{ id: 'a', goal: 'work', deps: [], maxAttempts: 2 }] }],
    ['mission.armed', { missionId: 'legacy', at: 1000 }],
    ['mission.started', { missionId: 'legacy', at: 1000 }],
    ['task.ready', { missionId: 'legacy', taskId: 'a', at: 1000 }],
    ['attempt.started', { attemptId: 'att_legacy', missionId: 'legacy', taskId: 'a', workerId: 'w', sessionId: 's', epoch: 1, leaseExpiresAt: 9_999_999_999, at: 1000 }],
    ['attempt.heartbeat', { attemptId: 'att_legacy', missionId: 'legacy', leaseExpiresAt: 9_999_999_999, at: 1100 }],
    ['attempt.session_bound', { attemptId: 'att_legacy', missionId: 'legacy', taskId: 'a', sessionId: 'child', at: 1200 }],
    ['attempt.submitted', { attemptId: 'att_legacy', missionId: 'legacy', taskId: 'a', epoch: 1, output: { ok: true }, checkpoint: { sessionSeq: 1 }, handoff: null, at: 1300 }],
    ['task.verifying', { missionId: 'legacy', taskId: 'a', at: 1400 }],
    ['evaluation.recorded', { evaluationId: 'eval_legacy', missionId: 'legacy', taskId: 'a', attemptId: 'att_legacy', evaluatorId: 'ev', verdict: 'pass', evidence: [{ hash: 'sha256:legacy' }], reason: '', at: 1500 }],
    ['mission.verifying', { missionId: 'legacy', at: 1500 }],
    ['mission.completed', { missionId: 'legacy', reason: 'done', at: 1500 }],
  ].map(([type, data], i) => ({ seq: i + 1, id: `evt_legacy_${i + 1}`, time: 1000 + i, type, data }))
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, legacy.map((e) => JSON.stringify(e)).join('\n') + '\n', 'utf8')
  const bytesBefore = fs.readFileSync(file, 'utf8')

  const view = new MissionRuntime({ file, readOnly: true })
  assert.equal(view.getMission('legacy').status, 'completed')
  assert.equal(view.getAttempt('att_legacy').status, 'settled')
  assert.equal(view.getAttempt('att_legacy').epoch, 1)
  assert.equal(view.getAttempt('att_legacy').sessionId, 'child')
  assert.deepEqual(view.listTasks('legacy').map((x) => x.status), ['done'])
  assert.equal(view.listEvaluations('legacy').length, 1)
  assert.throws(() => view.createMission({ id: 'ro', goal: 'nope' }), (e) => e.code === 'READ_ONLY')
  assert.throws(() => view.log.append('mission.created', { missionId: 'ro2', goal: 'nope', at: 1 }), (e) => e.code === 'READ_ONLY')
  assert.equal(fs.readFileSync(file, 'utf8'), bytesBefore, 'readOnly view never writes')

  // The same legacy log accepts new events from a normal writer (backward compatible).
  const writer = new MissionRuntime({ file, clock: () => 2000 })
  writer.createMission({ id: 'next', goal: 'new event on legacy log' })
  assert.equal(writer.getMission('next').status, 'draft')
  const events = readEvents(file)
  assert.equal(events.length, legacy.length + 1)
  assert.equal(events[events.length - 1].seq, legacy.length + 1)
  assert.equal(events[events.length - 1].type, 'mission.created')
  writer.close()
})
