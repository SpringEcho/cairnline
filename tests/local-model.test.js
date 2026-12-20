// SPDX-License-Identifier: MIT
// ADR-0061: local llama.cpp model adapter unit tests (real inference in smoke).
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { LlamaCliModelAdapter, LOCAL_MODEL_BLOCKED_CODE, createLocalModelRuntime } from '../src/mission/local-model.js'

test('LlamaCliModelAdapter reports explicit blocked when binary/model missing', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cairnline-local-model-missing-')); try {
    const a = new LlamaCliModelAdapter({ runtimeDir: dir }); const s = a.status(); assert.equal(s.available, false); assert.equal(s.blocked, true); assert.equal(s.code, LOCAL_MODEL_BLOCKED_CODE)
    await assert.rejects(() => a.chat('Once upon a time'), (e) => e.code === LOCAL_MODEL_BLOCKED_CODE && e.blocked === true)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test('LlamaCliModelAdapter builds llama-cli args, parses generated content, supports deterministic seeds', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cairnline-local-model-fake-')); try {
    fs.mkdirSync(path.join(dir, 'llama')); fs.writeFileSync(path.join(dir, 'llama', 'llama-cli.exe'), 'x'); fs.writeFileSync(path.join(dir, 'stories260K.gguf'), 'x')
    let seen = null
    const spawnImpl = (exe, args) => { seen = { exe, args }; return { status: 0, stdout: 'banner\r\n\r\n> Once upon a time\r\n"Hello" world.\r\nMore\r\n\r\n[ Prompt: 1 t/s | Generation: 2 t/s ]\r\n\r\nExiting...\r\n', stderr: '' } }
    const a = new LlamaCliModelAdapter({ runtimeDir: dir, spawnImpl })
    const r = await a.chat('Once upon a time', { maxTokens: 12, temp: 0, seed: 7, threads: 3 }); assert.equal(r.content, '"Hello" world.\nMore'); assert.equal(r.model, 'stories260K.gguf'); assert.equal(r.runtime, 'llama.cpp')
    assert.ok(seen.args.includes('-m')); assert.equal(seen.args[seen.args.indexOf('-m') + 1], a.modelPath); assert.equal(seen.args[seen.args.indexOf('-p') + 1], 'Once upon a time'); assert.equal(seen.args[seen.args.indexOf('-n') + 1], '12'); assert.equal(seen.args[seen.args.indexOf('--seed') + 1], '7'); assert.ok(seen.args.includes('--single-turn')); assert.ok(seen.args.includes('--log-disable'))
    assert.deepEqual((await a.chat('Once upon a time')).content, '"Hello" world.\nMore')
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test('LlamaCliModelAdapter maps non-zero/timeout/empty output to structured errors', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cairnline-local-model-err-')); try {
    fs.mkdirSync(path.join(dir, 'llama')); fs.writeFileSync(path.join(dir, 'llama', 'llama-cli.exe'), 'x'); fs.writeFileSync(path.join(dir, 'stories260K.gguf'), 'x')
    await assert.rejects(() => new LlamaCliModelAdapter({ runtimeDir: dir, spawnImpl: () => ({ status: 1, stdout: '', stderr: 'failed' }) }).chat('p'), (e) => e.code === 'LOCAL_MODEL_FAILED')
    await assert.rejects(() => new LlamaCliModelAdapter({ runtimeDir: dir, spawnImpl: () => ({ status: 1, stdout: '', stderr: '', error: { code: 'ETIMEDOUT', message: 'timeout' } }) }).chat('p'), (e) => e.code === 'LOCAL_MODEL_TIMEOUT')
    await assert.rejects(() => new LlamaCliModelAdapter({ runtimeDir: dir, spawnImpl: () => ({ status: 0, stdout: '> p\r\n\r\n[ Prompt: 1 ]', stderr: '' }) }).chat('p'), (e) => e.code === 'LOCAL_MODEL_EMPTY')
    await assert.rejects(() => new LlamaCliModelAdapter({ runtimeDir: dir, spawnImpl: () => ({ status: 0, stdout: '', stderr: '' }) }).chat(''), /must not be empty/)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test('createLocalModelRuntime resolves default <dataDir>/runtime/local-model and reports blocked/available', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cairnline-local-wiring-')); try {
    const missing = createLocalModelRuntime({ dataDir: dir, config: {}, env: {} }); assert.equal(missing.runtimeDir, path.join(dir, 'runtime', 'local-model')); assert.equal(missing.status.code, LOCAL_MODEL_BLOCKED_CODE); assert.equal(missing.status.available, false)
    const rt = missing.runtimeDir; fs.mkdirSync(path.join(rt, 'llama'), { recursive: true }); fs.writeFileSync(path.join(rt, 'llama', 'llama-cli.exe'), 'x'); fs.writeFileSync(path.join(rt, 'stories260K.gguf'), 'x'); const ok = createLocalModelRuntime({ dataDir: dir, config: {}, env: {} }); assert.equal(ok.status.available, true); assert.equal(ok.status.model, 'stories260K.gguf')
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})
