// SPDX-License-Identifier: MIT
// ADR-0056: QEMU microVM backend/adapter unit tests (real boot in smoke script).
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { QemuContainerBackend, QemuContainerWorkerAdapter, QEMU_BLOCKED_CODE } from '../src/mission/qemu-container.js'

test('QemuContainerBackend reports explicit blocked status when runtime assets are missing', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cairnline-qemu-missing-')); try {
    const b = new QemuContainerBackend({ runtimeDir: dir }); const s = b.status(); assert.equal(s.available, false); assert.equal(s.blocked, true); assert.equal(s.code, QEMU_BLOCKED_CODE); assert.equal(s.checked.length, 3)
    assert.throws(() => b.requireOrBlock(), (e) => e.code === QEMU_BLOCKED_CODE && e.blocked === true)
    assert.throws(() => b.run({ script: 'echo hi' }), (e) => e.code === QEMU_BLOCKED_CODE)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test('QemuContainerWorkerAdapter parses JSON envelope/plain output and maps non-zero exit', async () => {
  const mk = (result) => ({ run: async (args) => ({ output: result, exitCode: 0, raw: { args } }) })
  const a = new QemuContainerWorkerAdapter({ backend: mk('{"output":{"ok":true},"handoff":{"summary":"vm"},"checkpoint":{"step":1}}'), script: 'echo' })
  const r = await a.run({ task: { id: 't' }, missionId: 'm' }); assert.deepEqual(r.output, { ok: true }); assert.deepEqual(r.handoff, { summary: 'vm' }); assert.deepEqual(r.checkpoint, { step: 1 })
  const p = await new QemuContainerWorkerAdapter({ backend: mk('plain vm output'), script: 'echo' }).run({}); assert.equal(p.output, 'plain vm output')
  const failing = new QemuContainerWorkerAdapter({ backend: { run: async () => ({ output: 'oops', exitCode: 7 }) }, script: 'echo', permanentOnNonZero: true })
  await assert.rejects(() => failing.run({}), (e) => e.code === 'QEMU_WORKER_NONZERO' && e.exitCode === 7 && e.classification === 'permanent')
})

test('QemuContainerWorkerAdapter validates options and propagates backend blocked/timeout errors', async () => {
  assert.throws(() => new QemuContainerWorkerAdapter({ script: 'x' }), /requires backend/); assert.throws(() => new QemuContainerWorkerAdapter({ backend: {} }), /requires script/)
  const blocked = new QemuContainerBackend({ runtimeDir: path.join(os.tmpdir(), 'cairnline-qemu-does-not-exist-xyz') }); let called = 0
  const a = new QemuContainerWorkerAdapter({ backend: { run: async () => { called++; return blocked.run({ script: 'x' }) } }, script: 'echo' })
  await assert.rejects(() => a.run({}), (e) => e.code === QEMU_BLOCKED_CODE); assert.equal(called, 1)
})
