// SPDX-License-Identifier: MIT
// ADR-0093/0094: AutoPilotRunner.runRouted dispatches routing decisions to the
// best-of-N executor, the normal mission DAG driver, or explicit single-pass.
import test from 'node:test'
import assert from 'node:assert/strict'
import { AutoPilotRunner } from '../src/autopilot/auto-runner.js'

const makeRunner = () => {
  const runner = new AutoPilotRunner({ runtime: null, dataDir: process.cwd(), config: {} })
  runner._log = () => {}
  const calls = []
  runner.run = async (missionId, opts) => { calls.push({ method: 'run', missionId, opts }); return { method: 'run', missionId } }
  runner.runBestOfN = async (missionId, opts) => { calls.push({ method: 'runBestOfN', missionId, opts }); return { method: 'runBestOfN', missionId } }
  return { runner, calls }
}

test('runRouted dispatches best-of-n to runBestOfN with candidates/concurrency/budget/taskId', async () => {
  const { runner, calls } = makeRunner()
  const r = await runner.runRouted('m1', { parent: { id: 'p' }, routing: { mode: 'best-of-n', candidates: 3, concurrency: 2, budget: { maxCostMicros: 1000 }, taskId: 't1' } })
  assert.equal(r.method, 'runBestOfN'); assert.equal(calls.length, 1); assert.equal(calls[0].method, 'runBestOfN')
  assert.equal(calls[0].opts.candidates, 3); assert.equal(calls[0].opts.concurrency, 2); assert.deepEqual(calls[0].opts.budget, { maxCostMicros: 1000 }); assert.equal(calls[0].opts.taskId, 't1')
})

test('runRouted dispatches mission to run and single-pass is not orchestrated', async () => {
  const { runner, calls } = makeRunner()
  const m = await runner.runRouted('m2', { parent: { id: 'p' }, routing: { mode: 'mission' } })
  assert.equal(m.method, 'run'); assert.equal(calls.length, 1); assert.equal(calls[0].method, 'run')
  const s = await runner.runRouted('m3', { parent: { id: 'p' }, routing: { mode: 'single-pass', needsMemory: true } })
  assert.equal(s.status, 'skipped'); assert.equal(s.reason, 'single-pass-not-orchestrated'); assert.equal(s.routing.mode, 'single-pass'); assert.equal(calls.length, 1, 'single-pass must not create/dispatch a mission run')
  const d = await runner.runRouted('m4', { parent: { id: 'p' } })
  assert.equal(d.method, 'run'); assert.equal(calls.length, 2, 'default routing falls back to mission run')
})

test('runRouted requires missionId and respects config.routing.mode fallback', async () => {
  const { runner, calls } = makeRunner()
  await assert.rejects(() => runner.runRouted(''), /requires missionId/)
  runner.config.routing = { mode: 'single-pass' }
  const s = await runner.runRouted('m5', { parent: { id: 'p' } })
  assert.equal(s.status, 'skipped'); assert.equal(calls.length, 0)
})
