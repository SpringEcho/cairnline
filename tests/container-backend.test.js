// SPDX-License-Identifier: MIT
// M3 container backend capability / explicit blocked tests (ADR-0036).
import test from 'node:test'
import assert from 'node:assert/strict'
import { ContainerBackend, probeContainerRuntime, CONTAINER_BLOCKED_CODE } from '../src/mission/container.js'

test('probeContainerRuntime selects the first available candidate and reports version', () => {
  const calls = []
  const runner = (command, args, opts) => { calls.push({ command, args }); return command === 'podman' ? { status: 0, stdout: 'podman version 5.2.0\n' } : { status: 1, stdout: '', stderr: 'not found' } }
  const result = probeContainerRuntime({ runner, candidates: ['docker', 'podman'] })
  assert.equal(result.available, true); assert.equal(result.blocked, false); assert.equal(result.runtime, 'podman'); assert.equal(result.version, 'podman version 5.2.0'); assert.equal(result.code, null)
  assert.deepEqual(calls.map((c) => c.command), ['docker', 'podman']); assert.deepEqual(calls[0].args, ['--version']); assert.equal(result.checked.length, 1)
})

test('probeContainerRuntime returns explicit blocked status when no runtime is available', () => {
  const result = probeContainerRuntime({ runner: () => ({ status: 127, stdout: '', error: { code: 'ENOENT' } }), candidates: ['docker', 'podman'] })
  assert.equal(result.available, false); assert.equal(result.blocked, true); assert.equal(result.code, CONTAINER_BLOCKED_CODE); assert.equal(result.runtime, null); assert.equal(result.checked.length, 2); assert.match(result.reason, /refusing silent in-place fallback/)
})

test('ContainerBackend requireOrBlock throws structured blocked error and never degrades', () => {
  const backend = new ContainerBackend({ candidates: ['docker'], runner: () => ({ status: 1, stdout: '' }), image: 'cairnline/worker:0.3', required: true })
  const status = backend.status(); assert.equal(status.blocked, true); assert.equal(status.required, true); assert.equal(status.image, 'cairnline/worker:0.3')
  assert.throws(() => backend.requireOrBlock(), (e) => e.code === CONTAINER_BLOCKED_CODE && e.blocked === true && e.status?.image === 'cairnline/worker:0.3')
})

test('ContainerBackend caches status, accepts available runtime, and tolerates a throwing runner as blocked', () => {
  let calls = 0
  const ok = new ContainerBackend({ candidates: ['docker'], runner: () => { calls++; return { status: 0, stdout: 'Docker version 27.0.0' } } })
  assert.equal(ok.requireOrBlock().runtime, 'docker'); assert.equal(ok.status().runtime, 'docker'); assert.equal(calls, 1, 'status is cached')
  let throwCalls = 0
  const broken = new ContainerBackend({ runner: () => { throwCalls++; throw Object.assign(new Error('spawn failed'), { code: 'EACCES' }) }, candidates: ['docker'] })
  const s = broken.status(); assert.equal(s.blocked, true); assert.equal(s.code, CONTAINER_BLOCKED_CODE); assert.equal(s.checked[0].error, 'EACCES'); assert.equal(throwCalls, 1)
})
