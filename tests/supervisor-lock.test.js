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
