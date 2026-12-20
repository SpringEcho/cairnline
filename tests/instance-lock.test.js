// SPDX-License-Identifier: MIT
// ADR-0063: general single-writer dataDir instance lock tests.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { acquireInstanceLock, readInstanceLock } from '../src/core/instance-lock.js'

test('instance lock is exclusive across writers, reclaims stale locks and supports safe same-pid takeover', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cairnline-instlock-')); let now = Date.now(); try {
    const a = acquireInstanceLock({ dataDir: dir, pid: 111, now: () => now, staleMs: 500 }); assert.equal(a.assertHeld(), true); assert.equal(readInstanceLock({ dataDir: dir }).pid, 111)
    assert.throws(() => acquireInstanceLock({ dataDir: dir, pid: 222, now: () => now, staleMs: 500 }), (e) => e.code === 'INSTANCE_LOCKED' && e.owner.pid === 111)
    now += 600000; const b = acquireInstanceLock({ dataDir: dir, pid: 222, now: () => now, staleMs: 500 }); assert.equal(readInstanceLock({ dataDir: dir }).pid, 222); assert.equal(a.release(), false, 'old holder must not remove new lock')
    const b2 = acquireInstanceLock({ dataDir: dir, pid: 222, now: () => now, staleMs: 500, samePidTakeover: true }); assert.notEqual(b2.token, b.token); assert.equal(b.owns(), false); assert.equal(b.release(), false); assert.equal(b2.assertHeld(), true)
    b2.heartbeat(); assert.equal(readInstanceLock({ dataDir: dir }).heartbeatAt, now); assert.equal(b2.release(), true); const c = acquireInstanceLock({ dataDir: dir, pid: 333, now: () => now, staleMs: 500 }); assert.equal(c.release(), true)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test('lock loss is detected by assertHeld after directory removed', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cairnline-instlock-loss-')); try { const a = acquireInstanceLock({ dataDir: dir }); fs.rmSync(a.lockPath, { recursive: true, force: true }); assert.equal(a.owns(), false); assert.throws(() => a.assertHeld(), (e) => e.code === 'INSTANCE_LOCK_LOST'); assert.equal(a.heartbeat(), false) } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})
