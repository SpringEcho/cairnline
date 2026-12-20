// SPDX-License-Identifier: MIT
// ADR-0056: QEMU microVM backend/adapter unit tests (real boot in smoke script).
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { QemuContainerBackend, QemuContainerWorkerAdapter, QEMU_BLOCKED_CODE, verifyQemuBundle } from '../src/mission/qemu-container.js'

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

test('verifyQemuBundle validates required assets and SHA-256 hashes of an offline bundle', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cairnline-qemu-bundle-')); try {
    assert.equal(verifyQemuBundle(dir).ok, false)
    fs.mkdirSync(path.join(dir, 'qemu'), { recursive: true }); fs.mkdirSync(path.join(dir, 'cache'), { recursive: true })
    const files = { 'qemu/qemu-system-x86_64.exe': 'fake-qemu', 'cache/vmlinuz-virt': 'fake-kernel', 'cache/alpine-minirootfs.tar.gz': 'fake-rootfs' }
    const assets = {}
    for (const [rel, data] of Object.entries(files)) { fs.writeFileSync(path.join(dir, rel), data); assets[rel] = crypto.createHash('sha256').update(data).digest('hex') }
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ assets })); assert.equal(verifyQemuBundle(dir).ok, true)
    fs.writeFileSync(path.join(dir, 'cache/vmlinuz-virt'), 'tampered'); const bad = verifyQemuBundle(dir); assert.equal(bad.ok, false); assert.ok(bad.errors.some((e) => e.includes('sha256 mismatch for cache/vmlinuz-virt')))
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ assets: { '../escape': assets['cache/vmlinuz-virt'], ...assets } })); const unsafe = verifyQemuBundle(dir); assert.equal(unsafe.ok, false); assert.ok(unsafe.errors.some((e) => e.includes('unsafe asset path')))
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})
