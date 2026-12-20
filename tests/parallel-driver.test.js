// SPDX-License-Identifier: MIT
// M3 parallel DAG driver tests (ADR-0032).
import test from 'node:test'
import assert from 'node:assert/strict'
import { MissionRuntime } from '../src/mission/runtime.js'
import { MissionDriver, FunctionWorkerAdapter, FunctionEvaluator } from '../src/mission/driver.js'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
function setup(tasks) {
  const rt = new MissionRuntime({ clock: () => 1_000_000 })
  rt.createMission({ id: 'm', goal: 'parallel' }); rt.acceptPlan('m', { tasks })
  rt.armMission('m', { expectedRevision: rt.getMission('m').revision }); rt.startMission('m', { expectedRevision: rt.getMission('m').revision })
  return rt
}
const passEvaluator = () => new FunctionEvaluator({ id: 'ev', evaluate: async ({ attempt }) => ({ verdict: 'pass', evidence: [{ hash: `sha256:${attempt.id}` }] }) })

test('runParallel executes a diamond DAG with bounded concurrency and unlocks dependents only after both parents finish', async () => {
  const rt = setup([
    { id: 'a', goal: 'root', maxAttempts: 2 },
    { id: 'b', goal: 'left', deps: ['a'], maxAttempts: 2 },
    { id: 'c', goal: 'right', deps: ['a'], maxAttempts: 2 },
    { id: 'd', goal: 'join', deps: ['b', 'c'], maxAttempts: 2 },
  ])
  const events = []
  const worker = new FunctionWorkerAdapter({ id: 'w', sessionId: ({ task }) => `sess-${task.id}`, run: async ({ task }) => {
    events.push({ type: 'start', id: task.id, at: Date.now() })
    await sleep(task.id === 'b' || task.id === 'c' ? 70 : 15)
    events.push({ type: 'end', id: task.id, at: Date.now() })
    return { output: { task: task.id } }
  } })
  const result = await new MissionDriver({ runtime: rt }).runParallel('m', { worker, evaluator: passEvaluator(), concurrency: 2 })
  const starts = Object.fromEntries(events.filter((e) => e.type === 'start').map((e) => [e.id, e.at]))
  const ends = Object.fromEntries(events.filter((e) => e.type === 'end').map((e) => [e.id, e.at]))
  assert.equal(result.status, 'completed'); assert.equal(result.steps, 4); assert.equal(result.maxConcurrent, 2)
  assert.ok(starts.a <= starts.b && starts.a <= starts.c)
  assert.ok(ends.a <= starts.b && ends.a <= starts.c, 'children start after root done')
  assert.ok(starts.b < ends.c && starts.c < ends.b, 'b and c overlap in time')
  assert.ok(starts.d >= ends.b && starts.d >= ends.c, 'join starts only after both parents finish')
  const attempts = rt.getState('m').attempts
  assert.equal(attempts.length, 4)
  assert.deepEqual(attempts.map((a) => a.sessionId).sort(), ['sess-a', 'sess-b', 'sess-c', 'sess-d'])
  assert.ok(attempts.every((a) => a.status === 'settled'))
})

test('runParallel caps active pipelines at concurrency for many independent tasks and completes all', async () => {
  const tasks = Array.from({ length: 6 }, (_, i) => ({ id: `t${i}`, goal: 'work', maxAttempts: 2 }))
  const rt = setup(tasks)
  let active = 0; let peak = 0; const seen = new Set()
  const worker = new FunctionWorkerAdapter({ id: 'w', sessionId: ({ task }) => `s-${task.id}`, run: async ({ task }) => {
    active++; peak = Math.max(peak, active); seen.add(task.id); await sleep(25); active--
    return { output: { ok: true } }
  } })
  const result = await new MissionDriver({ runtime: rt }).runParallel('m', { worker, evaluator: passEvaluator(), concurrency: 2 })
  assert.equal(result.status, 'completed'); assert.equal(result.steps, 6); assert.equal(result.workerRuns, 6)
  assert.equal(result.maxConcurrent, 2); assert.ok(peak <= 2, `peak worker overlap ${peak}`); assert.equal(seen.size, 6)
  assert.ok(rt.listTasks('m').every((t) => t.status === 'done'))
})

test('runParallel isolates a retryable worker failure: retries in a new epoch while sibling task continues', async () => {
  const rt = setup([{ id: 'flaky', goal: 'a', maxAttempts: 2 }, { id: 'steady', goal: 'b', maxAttempts: 2 }])
  let flakyCalls = 0
  const worker = new FunctionWorkerAdapter({ id: 'w', sessionId: ({ task }) => `s-${task.id}`, run: async ({ task }) => {
    if (task.id === 'flaky') { flakyCalls++; if (flakyCalls === 1) { const e = new Error('temporary'); e.classification = 'transient'; throw e } }
    await sleep(20); return { output: { ok: true } }
  } })
  const result = await new MissionDriver({ runtime: rt }).runParallel('m', { worker, evaluator: passEvaluator(), concurrency: 2 })
  assert.equal(result.status, 'completed'); assert.equal(result.retries, 1); assert.equal(result.workerErrors, 1); assert.equal(result.driverErrors, 0)
  const state = rt.getState('m')
  const flakyAttempts = state.attempts.filter((a) => a.taskId === 'flaky')
  assert.equal(flakyAttempts.length, 2); assert.deepEqual(flakyAttempts.map((a) => a.status), ['failed', 'settled']); assert.equal(flakyAttempts[1].epoch, 2)
  assert.equal(state.tasks.find((t) => t.id === 'steady').status, 'done')
})

test('runParallel permanent failure resolves without rejecting the driver, and maxSteps bounds launches', async () => {
  const rt = setup([{ id: 'bad', goal: 'bad', maxAttempts: 1 }])
  const worker = new FunctionWorkerAdapter({ id: 'w', sessionId: ({ task }) => `s-${task.id}`, run: async ({ task }) => {
    if (task.id === 'bad') { const e = new Error('permanent'); e.classification = 'permanent'; throw e }
    return { output: { ok: true } }
  } })
  const result = await new MissionDriver({ runtime: rt }).runParallel('m', { worker, evaluator: passEvaluator(), concurrency: 2 })
  assert.equal(result.status, 'failed'); assert.equal(result.driverErrors, 0); assert.equal(result.workerErrors, 1)
  const state = rt.getState('m')
  assert.equal(state.tasks.find((t) => t.id === 'bad').status, 'failed')
  // maxSteps cap leaves remaining independent tasks ready and reports maxStepsReached.
  const rt2 = setup(Array.from({ length: 4 }, (_, i) => ({ id: `x${i}`, goal: 'w', maxAttempts: 2 })))
  const w2 = new FunctionWorkerAdapter({ id: 'w', sessionId: ({ task }) => `s-${task.id}`, run: async () => ({ output: { ok: true } }) })
  const capped = await new MissionDriver({ runtime: rt2 }).runParallel('m', { worker: w2, evaluator: passEvaluator(), concurrency: 2, maxSteps: 1 })
  assert.equal(capped.steps, 1); assert.equal(capped.status, 'running'); assert.equal(capped.maxStepsReached, true)
  assert.equal(rt2.listTasks('m').filter((t) => t.status === 'done').length, 1)
  assert.equal(rt2.listTasks('m').filter((t) => t.status === 'ready').length, 3)
})
