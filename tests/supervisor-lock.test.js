// SPDX-License-Identifier: MIT
// ADR-0048: MissionSupervisor multi-instance single-writer lock tests.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MissionRuntime } from '../src/mission/runtime.js'
import { MissionSupervisor } from '../src/mission/supervisor.js'

function tmp(t) { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cairnline-sup-lock-')); t.after(() => { try { fs.rmSync(d, { recursive: true, force: true }) } catch {} }); return d }

test('start acquires lock directory; second supervisor start returns false while held; stop releases for next owner', (t) => {
  const dir = tmp(t); const lockFile = path.join(dir, 'mission', 'supervisor.lock'); const rt = new MissionRuntime({ clock: () => Date.now() })
  const a = new MissionSupervisor({ runtime: rt, lockFile }); const b = new MissionSupervisor({ runtime: rt, lockFile })
  assert.equal(a.start({ intervalMs: 1000 }), true); assert.equal(fs.existsSync(lockFile), true); assert.match(fs.readFileSync(path.join(lockFile, 'owner'), 'utf8'), /^\d+\n$/)
  assert.equal(b.start({ intervalMs: 1000 }), false); assert.equal(b.stop(), false, 'non-owner stop does not remove lock')
  assert.equal(fs.existsSync(lockFile), true); assert.equal(a.stop(), true); assert.equal(fs.existsSync(lockFile), false)
  assert.equal(b.start({ intervalMs: 1000 }), true); assert.equal(b.stop(), true); assert.equal(fs.existsSync(lockFile), false)
})

test('supervisor without lockFile has no filesystem lock and existing start/stop semantics remain', () => {
  const rt = new MissionRuntime({ clock: () => Date.now() }); const s = new MissionSupervisor({ runtime: rt })
  assert.equal(s.start({ intervalMs: 1000 }), true); assert.equal(s.start({ intervalMs: 1000 }), false); assert.equal(s.stop(), true); assert.equal(s.stop(), false)
})

test('stale lock directory is reclaimed after lockStaleMs; fresh lock is respected', (t) => {
  const dir = tmp(t); const lockFile = path.join(dir, 'mission', 'supervisor.lock'); const rt = new MissionRuntime({ clock: () => Date.now() })
  fs.mkdirSync(lockFile, { recursive: true }); const old = new Date(Date.now() - 5000); fs.utimesSync(lockFile, old, old)
  const a = new MissionSupervisor({ runtime: rt, lockFile, lockStaleMs: 50 })
  assert.equal(a.start({ intervalMs: 1000 }), true); assert.equal(fs.existsSync(lockFile), true); a.stop()
  fs.mkdirSync(lockFile, { recursive: true }); const fresh = new MissionSupervisor({ runtime: rt, lockFile, lockStaleMs: 60000 })
  assert.equal(fresh.start({ intervalMs: 1000 }), false); assert.equal(fs.existsSync(lockFile), true); fs.rmSync(lockFile, { recursive: true, force: true })
})

test('tick refreshes held lock mtime as heartbeat so a live owner stays fresh', async (t) => {
  const dir = tmp(t); const lockFile = path.join(dir, 'mission', 'supervisor.lock'); const rt = new MissionRuntime({ clock: () => Date.now() })
  const s = new MissionSupervisor({ runtime: rt, lockFile, lockStaleMs: 60 }); assert.equal(s.start({ intervalMs: 1000 }), true)
  const old = new Date(Date.now() - 5000); fs.utimesSync(lockFile, old, old); const before = fs.statSync(lockFile).mtimeMs
  await s.tick({ now: Date.now() }); const after = fs.statSync(lockFile).mtimeMs
  assert.ok(after > before, 'held lock mtime refreshed'); const contender = new MissionSupervisor({ runtime: rt, lockFile, lockStaleMs: 60000 }); assert.equal(contender.start({ intervalMs: 1000 }), false)
  s.stop(); assert.equal(fs.existsSync(lockFile), false)
})
