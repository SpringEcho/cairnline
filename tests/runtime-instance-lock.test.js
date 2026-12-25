// SPDX-License-Identifier: MIT
// ADR-0084: bare MissionRuntime writes are single-writer guarded by the general
// instance lock (lazily acquired at first durable write, anchored next to the
// JSONL log), while read-only projections and legacy readers stay lock-free.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MissionRuntime } from '../src/mission/runtime.js'
import { JsonlLog, JSONL_CONCURRENT_WRITE_CODE } from '../src/core/jsonl-log.js'
import { acquireInstanceLock, readInstanceLock, INSTANCE_LOCKED_CODE, INSTANCE_LOCK_LOST_CODE } from '../src/core/instance-lock.js'

function tempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `cairnline-rtlock-${prefix}-`))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

const runtimeLockOptions = (dir) => ({ lockDir: path.join(dir, '.locks'), name: 'runtime' })
const eventCount = (file) => { try { return fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).length } catch { return 0 } }

test('bare MissionRuntime acquires the runtime lock on first write, not on construction, and close() releases it', (t) => {
  const dir = tempDir(t, 'acquire')
  const file = path.join(dir, 'events.jsonl')
  const rt = new MissionRuntime({ file, clock: () => 1000 })
  rt.createMission({ id: 'm1', goal: 'lock me' }) // first durable write -> lock acquired
  const owner = readInstanceLock(runtimeLockOptions(dir))
  assert.ok(owner, 'runtime lock is held after the first write')
  assert.equal(owner.pid, process.pid)
  assert.equal(owner.purpose, 'cairnline-single-writer')
  assert.equal(owner.token, rt._lock.token)
  assert.equal(rt.close(), true)
  assert.equal(readInstanceLock(runtimeLockOptions(dir)), null, 'close() releases the lock')
  assert.equal(rt.close(), false, 'close() is idempotent')
  assert.throws(() => rt.createMission({ id: 'm2', goal: 'after close' }), (e) => e.code === 'RUNTIME_CLOSED')
  assert.equal(eventCount(file), 1)
})

test('constructing a runtime for read-only replay does not create the lock or block a writer', (t) => {
  const dir = tempDir(t, 'construct')
  const file = path.join(dir, 'events.jsonl')
  const seed = new MissionRuntime({ file, clock: () => 1000 })
  seed.createMission({ id: 'm1', goal: 'seeded' })
  seed.close()
  const reader = new MissionRuntime({ file })
  assert.equal(reader.getMission('m1').status, 'draft')
  assert.equal(readInstanceLock(runtimeLockOptions(dir)), null, 'a runtime that never wrote holds no lock')
  const writer = new MissionRuntime({ file, clock: () => 1000 })
  writer.createMission({ id: 'm2', goal: 'writer' })
  assert.equal(readInstanceLock(runtimeLockOptions(dir)).pid, process.pid)
  // The earlier reader can keep serving projections; it never took the lock.
  assert.equal(reader.getMission('m1').status, 'draft')
  writer.close()
})

test('another writer holding the runtime lock blocks bare writes with INSTANCE_LOCKED and leaves no trace', (t) => {
  const dir = tempDir(t, 'blocked')
  const file = path.join(dir, 'events.jsonl')
  // pid + 1 stands in for a different process: samePidTakeover never applies.
  const other = acquireInstanceLock({ ...runtimeLockOptions(dir), pid: process.pid + 1, staleMs: 600_000 })
  const rt = new MissionRuntime({ file, clock: () => 1000 })
  const err = (() => { try { rt.createMission({ id: 'm1', goal: 'blocked' }); return null } catch (e) { return e } })()
  assert.ok(err)
  assert.equal(err.code, INSTANCE_LOCKED_CODE)
  assert.equal(err.code, 'INSTANCE_LOCKED')
  assert.equal(err.owner.pid, process.pid + 1)
  assert.equal(fs.existsSync(file), false, 'rejected first write must not create the JSONL log')
  assert.equal(rt.listMissions().length, 0, 'rejected write must not mutate in-memory state')
  assert.equal(rt._lock, null, 'failed acquisition leaves no handle behind')
  assert.equal(other.assertHeld(), true, 'the existing owner still holds the lock')
  assert.equal(other.release(), true)
  // Once the other writer is gone, the same runtime acquires on its next write.
  rt.createMission({ id: 'm1', goal: 'now allowed' })
  assert.equal(readInstanceLock(runtimeLockOptions(dir)).pid, process.pid)
  assert.equal(eventCount(file), 1)
  rt.close()
})

test('read-only projection and readOnly:true view are never blocked by a held lock; readOnly cannot write', (t) => {
  const dir = tempDir(t, 'readonly')
  const file = path.join(dir, 'events.jsonl')
  const seed = new MissionRuntime({ file, clock: () => 1000 })
  seed.createMission({ id: 'm1', goal: 'read me' })
  seed.acceptPlan('m1', { tasks: [{ id: 'a', goal: 'work' }] })
  seed.armMission('m1', { expectedRevision: seed.getMission('m1').revision })
  seed.startMission('m1', { expectedRevision: seed.getMission('m1').revision })
  seed.claimTask('a', { workerId: 'w' })
  seed.close()

  const other = acquireInstanceLock({ ...runtimeLockOptions(dir), pid: process.pid + 1, staleMs: 600_000 })
  // Plain runtime (not readOnly): construction + queries work while the lock is held...
  const reader = new MissionRuntime({ file })
  assert.equal(reader.getMission('m1').status, 'running')
  assert.equal(reader.listTasks('m1')[0].status, 'running')
  assert.equal(reader.getAttempt(reader.listTasks('m1')[0].ownerAttempt).epoch, 1)
  // ...but its first write is refused.
  assert.throws(() => reader.cancelMission('m1', { expectedRevision: reader.getMission('m1').revision }), (e) => e.code === INSTANCE_LOCKED_CODE)
  // Explicit readOnly view: reads fine, every write is READ_ONLY before any lock check.
  const view = new MissionRuntime({ file, readOnly: true })
  assert.equal(view.getMission('m1').status, 'running')
  assert.throws(() => view.recoverOrphans({ now: 9_999_999_999 }), (e) => e.code === 'READ_ONLY')
  assert.throws(() => view.createMission({ id: 'x', goal: 'x' }), (e) => e.code === 'READ_ONLY')
  assert.equal(view.getMission('x'), null)
  assert.equal(other.assertHeld(), true)
  assert.equal(readInstanceLock(runtimeLockOptions(dir)).pid, process.pid + 1)
  other.release()
})

test('same-pid takeover (hot reload) supersedes the old runtime; the old handle refuses writes with INSTANCE_LOCK_LOST', (t) => {
  const dir = tempDir(t, 'takeover')
  const file = path.join(dir, 'events.jsonl')
  const rt1 = new MissionRuntime({ file, clock: () => 1000 })
  rt1.createMission({ id: 'm1', goal: 'first' })
  const token1 = rt1._lock.token

  const rt2 = new MissionRuntime({ file, clock: () => 1000 })
  rt2.createMission({ id: 'm2', goal: 'second' }) // same pid -> takeover
  const owner = readInstanceLock(runtimeLockOptions(dir))
  assert.equal(owner.pid, process.pid)
  assert.notEqual(owner.token, token1)
  assert.equal(owner.token, rt2._lock.token)
  assert.equal(rt1._lock.owns(), false)

  const before = eventCount(file)
  assert.throws(() => rt1.createMission({ id: 'm3', goal: 'stale writer' }), (e) => e.code === INSTANCE_LOCK_LOST_CODE && e.code === 'INSTANCE_LOCK_LOST')
  assert.equal(eventCount(file), before, 'superseded runtime appended nothing')
  assert.equal(rt1.getMission('m3'), null)
  assert.equal(rt1.close(), false, 'old handle must not remove the new owner lock')
  assert.equal(readInstanceLock(runtimeLockOptions(dir)).token, rt2._lock.token)
  rt2.createMission({ id: 'm4', goal: 'still the writer' })
  assert.equal(rt2.getMission('m1').status, 'draft', 'new runtime replayed the old log')
  assert.equal(eventCount(file), before + 1)
  assert.equal(rt2.close(), true)
  assert.equal(readInstanceLock(runtimeLockOptions(dir)), null)
})

test('lock lost mid-run (directory removed or stolen) is detected before the next append', (t) => {
  const dir = tempDir(t, 'lost')
  const file = path.join(dir, 'events.jsonl')
  const rt = new MissionRuntime({ file, clock: () => 1000 })
  rt.createMission({ id: 'm1', goal: 'started' })
  fs.rmSync(path.join(dir, '.locks'), { recursive: true, force: true })
  const before = eventCount(file)
  assert.throws(() => rt.createMission({ id: 'm2', goal: 'after loss' }), (e) => e.code === INSTANCE_LOCK_LOST_CODE)
  assert.equal(eventCount(file), before, 'lost lock must fail closed before writing')
  assert.equal(rt.getMission('m2'), null)
  rt.close()
  const reopened = new MissionRuntime({ file, clock: () => 1000 })
  reopened.createMission({ id: 'm2', goal: 'reopened' })
  assert.equal(reopened.getMission('m2').status, 'draft')
  reopened.close()
})

test('lock:false is the explicit unsafe opt-out (writes succeed while another pid holds the lock)', (t) => {
  const dir = tempDir(t, 'optout')
  const file = path.join(dir, 'events.jsonl')
  const other = acquireInstanceLock({ ...runtimeLockOptions(dir), pid: process.pid + 1, staleMs: 600_000 })
  const rt = new MissionRuntime({ file, clock: () => 1000, lock: false })
  rt.createMission({ id: 'm1', goal: 'unsafe opt-out' })
  assert.equal(rt.getMission('m1').status, 'draft')
  assert.equal(rt._lock, null)
  assert.equal(other.assertHeld(), true)
  other.release()
  rt.close()
})

test('dataDir-only runtime (no JSONL file) locks <dataDir>/.locks/runtime.lock on first write', (t) => {
  const dir = tempDir(t, 'datadir')
  const rt = new MissionRuntime({ dataDir: dir, clock: () => 1000 })
  rt.createMission({ id: 'm1', goal: 'in-memory with dataDir' })
  const owner = readInstanceLock({ dataDir: dir, name: 'runtime' })
  assert.ok(owner)
  assert.equal(owner.token, rt._lock.token)
  assert.equal(rt.close(), true)
  assert.equal(readInstanceLock({ dataDir: dir, name: 'runtime' }), null)
})

test('JsonlLog rejects appends from a second writer whose cached view is stale (JSONL_CONCURRENT_WRITE)', (t) => {
  const dir = tempDir(t, 'jsonl')
  const file = path.join(dir, 'events.jsonl')
  const logA = new JsonlLog(file)
  logA.append('x', 1)
  const logB = new JsonlLog(file)
  logB.append('x', 2) // logB loads seq 1 from disk, appends seq 2
  assert.equal(logB.lastSeq, 2)
  assert.throws(() => logA.append('x', 3), (e) => e.code === JSONL_CONCURRENT_WRITE_CODE && e.lastSeq === 1 && e.actualSize > e.expectedSize)
  assert.equal(logA.lastSeq, 1, 'rejected append leaves the stale cache untouched')
  // A fresh instance loads the current file and continues the sequence.
  const logC = new JsonlLog(file)
  assert.equal(logC.append('x', 3).seq, 3)
  assert.deepEqual(logC.read().map((e) => e.seq), [1, 2, 3])
  // Guard rejection happens before bytes are written and before the cache changes.
  const guarded = new JsonlLog(path.join(dir, 'guarded.jsonl'), { guard: () => { const e = new Error('nope'); e.code = 'GUARDED'; throw e } })
  assert.throws(() => guarded.append('x', 1), (e) => e.code === 'GUARDED')
  assert.equal(fs.existsSync(path.join(dir, 'guarded.jsonl')), false)
  assert.equal(guarded.lastSeq, 0)
})
