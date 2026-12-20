// SPDX-License-Identifier: MIT
// M3 container worker adapter tests (ADR-0052).
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { ContainerWorkerAdapter } from '../src/mission/container-worker.js'
import { CONTAINER_BLOCKED_CODE } from '../src/mission/container.js'
const okBackend = { requireOrBlock: () => ({ available: true, runtime: 'docker', version: 'Docker 27' }) }
const IMAGE = 'cairnline/worker@sha256:' + 'a'.repeat(64)
function fakeChild({ code = 0, stdout = '', stderr = '', inputSink = null } = {}) {
  const child = new EventEmitter(); child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.killed = false
  child.stdin = { end: (data) => { if (typeof inputSink === 'function') inputSink(data); else if (inputSink) inputSink.value = data } }
  child.kill = () => { child.killed = true; child.emit('close', null, 'SIGKILL') }
  process.nextTick(() => { if (stdout) child.stdout.emit('data', stdout); if (stderr) child.stderr.emit('data', stderr); if (code !== 0 || stderr === '') child.emit('close', code, null) })
  return child
}

test('ContainerWorkerAdapter builds hardened run args and passes attempt input on stdin', async () => {
  let seen = null; let stdin = null
  const spawnImpl = (runtime, args) => { seen = { runtime, args }; return fakeChild({ stdout: JSON.stringify({ output: { ok: true }, handoff: { summary: 'container done' }, checkpoint: { step: 1 } }), inputSink: (data) => { stdin = data } }) }
  const adapter = new ContainerWorkerAdapter({ backend: okBackend, image: IMAGE, memoryMb: 256, cpus: 1.5, pidsLimit: 64, spawnImpl })
  const r = await adapter.run({ missionId: 'm', task: { id: 't' }, attempt: { id: 'a', epoch: 2 }, handoff: { summary: 'prev' }, worktreePath: process.cwd() })
  assert.equal(seen.runtime, 'docker'); const a = seen.args
  assert.equal(a[0], 'run'); assert.ok(a.includes('--rm')); assert.ok(a.includes('--read-only')); assert.equal(a[a.indexOf('--network') + 1], 'none')
  assert.equal(a[a.indexOf('--memory') + 1], '256m'); assert.equal(a[a.indexOf('--cpus') + 1], '1.5'); assert.equal(a[a.indexOf('--pids-limit') + 1], '64'); assert.equal(a[a.indexOf('--security-opt') + 1], 'no-new-privileges')
  assert.ok(a.includes('--tmpfs')); assert.ok(a.includes('--volume')); assert.equal(a.at(-1), IMAGE); assert.equal(a[a.indexOf('--cap-drop') + 1], 'ALL'); assert.equal(a[a.indexOf('--user') + 1], '65534:65534')
  assert.equal(JSON.parse(stdin).missionId, 'm'); assert.equal(JSON.parse(stdin).task.id, 't'); assert.equal(JSON.parse(stdin).handoff.summary, 'prev')
  assert.deepEqual(r.output, { ok: true }); assert.deepEqual(r.handoff, { summary: 'container done' }); assert.equal(r.raw.runtime, 'docker'); assert.equal(r.raw.exitCode, 0)
})

test('ContainerWorkerAdapter throws structured blocked error before spawning when backend has no runtime', async () => {
  const blocked = { requireOrBlock: () => { const e = new Error('blocked'); e.code = CONTAINER_BLOCKED_CODE; throw e } }; let spawned = false
  const adapter = new ContainerWorkerAdapter({ backend: blocked, image: IMAGE, spawnImpl: () => { spawned = true } })
  await assert.rejects(() => adapter.run({ task: { id: 't' } }), (e) => e.code === CONTAINER_BLOCKED_CODE); assert.equal(spawned, false)
  assert.throws(() => new ContainerWorkerAdapter({ backend: okBackend }), /requires image/); assert.throws(() => new ContainerWorkerAdapter({ image: IMAGE }), /requires backend/)
})

test('ContainerWorkerAdapter maps non-zero exit to transient CONTAINER_EXIT_NONZERO (or permanent when configured) and parses plain text', async () => {
  const failing = new ContainerWorkerAdapter({ backend: okBackend, image: IMAGE, spawnImpl: () => fakeChild({ code: 3, stderr: 'oom' }) })
  await assert.rejects(() => failing.run({}), (e) => e.code === 'CONTAINER_EXIT_NONZERO' && e.exitCode === 3 && e.classification === 'transient' && /oom/.test(e.message))
  const permanent = new ContainerWorkerAdapter({ backend: okBackend, image: IMAGE, permanentOnNonZero: true, spawnImpl: () => fakeChild({ code: 4 }) })
  await assert.rejects(() => permanent.run({}), (e) => e.classification === 'permanent')
  const plain = await new ContainerWorkerAdapter({ backend: okBackend, image: IMAGE, spawnImpl: () => fakeChild({ stdout: 'plain container output' }) }).run({})
  assert.equal(plain.output, 'plain container output')
})

test('ContainerWorkerAdapter enforces timeout with SIGKILL and reports CONTAINER_TIMEOUT', async () => {
  const adapter = new ContainerWorkerAdapter({ backend: okBackend, image: IMAGE, timeoutMs: 50, spawnImpl: () => fakeChild({ stderr: 'x' }) })
  await assert.rejects(() => adapter.run({}), (e) => e.code === 'CONTAINER_TIMEOUT' && e.classification === 'transient')
})
