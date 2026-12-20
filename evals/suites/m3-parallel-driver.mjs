// SPDX-License-Identifier: MIT
// M3 parallel DAG driver fixtures (ADR-0032).
import { MissionRuntime } from '../../src/mission/runtime.js'
import { MissionDriver, FunctionWorkerAdapter, FunctionEvaluator } from '../../src/mission/driver.js'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
function setup(tasks) {
  const rt = new MissionRuntime({ clock: () => 1_000_000 })
  rt.createMission({ id: 'm', goal: 'parallel' }); rt.acceptPlan('m', { tasks })
  rt.armMission('m', { expectedRevision: rt.getMission('m').revision }); rt.startMission('m', { expectedRevision: rt.getMission('m').revision })
  return rt
}
const passEvaluator = () => new FunctionEvaluator({ id: 'ev', evaluate: async ({ attempt }) => ({ verdict: 'pass', evidence: [{ hash: `sha256:${attempt.id}` }] }) })

export default {
  name: 'm3-parallel-driver',
  version: '0.1.0',
  fixtures: [
    {
      id: 'parallel-diamond-dag',
      title: 'runParallel runs a diamond DAG with bounded concurrency; children overlap and join waits for both parents',
      async run() {
        const rt = setup([{ id: 'a', goal: 'root', maxAttempts: 2 }, { id: 'b', goal: 'left', deps: ['a'], maxAttempts: 2 }, { id: 'c', goal: 'right', deps: ['a'], maxAttempts: 2 }, { id: 'd', goal: 'join', deps: ['b', 'c'], maxAttempts: 2 }])
        const events = []
        const worker = new FunctionWorkerAdapter({ id: 'w', sessionId: ({ task }) => `sess-${task.id}`, run: async ({ task }) => { events.push({ type: 'start', id: task.id, at: Date.now() }); await sleep(task.id === 'b' || task.id === 'c' ? 70 : 15); events.push({ type: 'end', id: task.id, at: Date.now() }); return { output: { task: task.id } } } })
        const result = await new MissionDriver({ runtime: rt }).runParallel('m', { worker, evaluator: passEvaluator(), concurrency: 2 })
        const starts = Object.fromEntries(events.filter((e) => e.type === 'start').map((e) => [e.id, e.at])); const ends = Object.fromEntries(events.filter((e) => e.type === 'end').map((e) => [e.id, e.at]))
        const attempts = rt.getState('m').attempts
        const pass = result.status === 'completed' && result.steps === 4 && result.maxConcurrent === 2 && starts.a <= starts.b && starts.a <= starts.c && ends.a <= starts.b && ends.a <= starts.c && starts.b < ends.c && starts.c < ends.b && starts.d >= ends.b && starts.d >= ends.c && attempts.length === 4 && JSON.stringify(attempts.map((a) => a.sessionId).sort()) === JSON.stringify(['sess-a', 'sess-b', 'sess-c', 'sess-d']) && attempts.every((a) => a.status === 'settled')
        return { pass, baseline: 'serial driver runs one ready task at a time; no concurrent pipelines', cairnline: `status=${result.status}; steps=${result.steps}; maxConcurrent=${result.maxConcurrent}; b/cOverlap=${starts.b < ends.c && starts.c < ends.b}; joinAfterBoth=${starts.d >= ends.b && starts.d >= ends.c}` }
      },
    },
    {
      id: 'parallel-concurrency-cap',
      title: 'runParallel caps active pipelines at concurrency across six independent tasks and completes all',
      async run() {
        const rt = setup(Array.from({ length: 6 }, (_, i) => ({ id: `t${i}`, goal: 'work', maxAttempts: 2 })))
        let active = 0; let peak = 0; const seen = new Set()
        const worker = new FunctionWorkerAdapter({ id: 'w', sessionId: ({ task }) => `s-${task.id}`, run: async ({ task }) => { active++; peak = Math.max(peak, active); seen.add(task.id); await sleep(25); active--; return { output: { ok: true } } } })
        const result = await new MissionDriver({ runtime: rt }).runParallel('m', { worker, evaluator: passEvaluator(), concurrency: 2 })
        const pass = result.status === 'completed' && result.steps === 6 && result.workerRuns === 6 && result.maxConcurrent === 2 && peak <= 2 && seen.size === 6 && rt.listTasks('m').every((t) => t.status === 'done')
        return { pass, baseline: 'unbounded fan-out or serial only', cairnline: `status=${result.status}; steps=${result.steps}; maxConcurrent=${result.maxConcurrent}; observedPeak=${peak}` }
      },
    },
    {
      id: 'parallel-retry-isolation',
      title: 'Retryable worker failure retries in new epoch while sibling pipeline continues and mission completes',
      async run() {
        const rt = setup([{ id: 'flaky', goal: 'a', maxAttempts: 2 }, { id: 'steady', goal: 'b', maxAttempts: 2 }])
        let flakyCalls = 0
        const worker = new FunctionWorkerAdapter({ id: 'w', sessionId: ({ task }) => `s-${task.id}`, run: async ({ task }) => { if (task.id === 'flaky') { flakyCalls++; if (flakyCalls === 1) { const e = new Error('temporary'); e.classification = 'transient'; throw e } } await sleep(20); return { output: { ok: true } } } })
        const result = await new MissionDriver({ runtime: rt }).runParallel('m', { worker, evaluator: passEvaluator(), concurrency: 2 })
        const state = rt.getState('m'); const flakyAttempts = state.attempts.filter((a) => a.taskId === 'flaky')
        const pass = result.status === 'completed' && result.retries === 1 && result.workerErrors === 1 && result.driverErrors === 0 && flakyAttempts.length === 2 && flakyAttempts[0].status === 'failed' && flakyAttempts[1].status === 'settled' && flakyAttempts[1].epoch === 2 && state.tasks.find((t) => t.id === 'steady').status === 'done'
        return { pass, baseline: 'failure aborts whole batch or loses sibling progress', cairnline: `status=${result.status}; retries=${result.retries}; flakyEpochs=${flakyAttempts.map((a) => a.epoch + ':' + a.status).join(',')}; steady=${state.tasks.find((t) => t.id === 'steady').status}` }
      },
    },
    {
      id: 'parallel-permanent-and-maxsteps',
      title: 'Permanent failure resolves without rejecting driver; maxSteps bounds launches leaving remaining tasks ready',
      async run() {
        const rt = setup([{ id: 'bad', goal: 'bad', maxAttempts: 1 }])
        const worker = new FunctionWorkerAdapter({ id: 'w', sessionId: ({ task }) => `s-${task.id}`, run: async () => { const e = new Error('permanent'); e.classification = 'permanent'; throw e } })
        const result = await new MissionDriver({ runtime: rt }).runParallel('m', { worker, evaluator: passEvaluator(), concurrency: 2 })
        const permanentOk = result.status === 'failed' && result.driverErrors === 0 && result.workerErrors === 1 && rt.getState('m').tasks.find((t) => t.id === 'bad').status === 'failed'
        const rt2 = setup(Array.from({ length: 4 }, (_, i) => ({ id: `x${i}`, goal: 'w', maxAttempts: 2 })))
        const w2 = new FunctionWorkerAdapter({ id: 'w', sessionId: ({ task }) => `s-${task.id}`, run: async () => ({ output: { ok: true } }) })
        const capped = await new MissionDriver({ runtime: rt2 }).runParallel('m', { worker: w2, evaluator: passEvaluator(), concurrency: 2, maxSteps: 1 })
        const capOk = capped.steps === 1 && capped.status === 'running' && capped.maxStepsReached === true && rt2.listTasks('m').filter((t) => t.status === 'done').length === 1 && rt2.listTasks('m').filter((t) => t.status === 'ready').length === 3
        const pass = permanentOk && capOk
        return { pass, baseline: 'driver rejects on permanent failure or ignores maxSteps under concurrency', cairnline: `permanent=${result.status}/${result.workerErrors}/${result.driverErrors}; cappedSteps=${capped.steps}; cappedStatus=${capped.status}; maxStepsReached=${capped.maxStepsReached}` }
      },
    },
  ],
}
