// SPDX-License-Identifier: MIT
// ADR-0065: plugin default isolation wiring tests.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { createQemuIsolation } from '../src/mission/qemu-container.js'
import { normalizeConfig } from '../src/config.js'

test('default config selects container isolation with explicit blocked when runtime is absent (no silent downgrade)', () => {
  const cfg = normalizeConfig({}); assert.equal(cfg.mission.isolation.mode, 'container'); assert.equal(cfg.mission.isolation.allowWorktreeFallback, false)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cairnline-iso-missing-')); try {
    const iso = createQemuIsolation({ dataDir: dir, config: { mode: 'container', runtimeDir: path.join(dir, 'missing') } }); assert.equal(iso.mode, 'container'); assert.equal(iso.blocked, true); assert.equal(iso.status.code, 'QEMU_RUNTIME_UNAVAILABLE'); assert.equal(iso.runtimeDir, path.join(dir, 'missing'))
    assert.throws(() => iso.requireContainer(), (e) => e.code === 'QEMU_RUNTIME_UNAVAILABLE')
    assert.throws(() => iso.createWorker({ worktreeManager: { create() {}, commitWorktree() {} }, script: 'echo' }), (e) => e.code === 'QEMU_RUNTIME_UNAVAILABLE')
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test('createQemuIsolation verifies manifest hashes and resolves default <dataDir>/runtime/qemu-container', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cairnline-iso-valid-')); const runtime = path.join(dir, 'runtime', 'qemu-container'); try {
    fs.mkdirSync(path.join(runtime, 'qemu'), { recursive: true }); fs.mkdirSync(path.join(runtime, 'cache'), { recursive: true }); const assets = {}
    for (const [rel, data] of Object.entries({ 'qemu/qemu-system-x86_64.exe': 'q', 'qemu/qemu-system-x86_64w.exe': 'qw', 'cache/vmlinuz-virt': 'k', 'cache/alpine-minirootfs.tar.gz': 'r' })) { fs.writeFileSync(path.join(runtime, rel), data); assets[rel] = crypto.createHash('sha256').update(data).digest('hex') }
    fs.writeFileSync(path.join(runtime, 'manifest.json'), JSON.stringify({ format: 'test', assets }))
    const iso = createQemuIsolation({ dataDir: dir, config: {}, env: {} }); assert.equal(iso.runtimeDir, runtime); assert.equal(iso.blocked, false); assert.equal(iso.status.available, true); assert.equal(iso.bundle.ok, true)
    const worker = iso.createWorker({ worktreeManager: { create() {}, commitWorktree() {} }, script: 'echo' }); assert.equal(worker.constructor.name, 'QemuWorktreeWorkerAdapter')
    fs.writeFileSync(path.join(runtime, 'cache', 'vmlinuz-virt'), 'tampered'); const bad = createQemuIsolation({ dataDir: dir, config: {}, env: {} }); assert.equal(bad.blocked, true); assert.equal(bad.status.code, 'QEMU_BUNDLE_INVALID')
    const fallback = createQemuIsolation({ dataDir: dir, config: { mode: 'worktree', allowWorktreeFallback: true }, env: {} }); assert.equal(fallback.mode, 'worktree'); assert.equal(fallback.blocked, false); assert.equal(fallback.worktreeFallbackAllowed, true)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})
