// SPDX-License-Identifier: MIT
// M2 MissionDriver (ADR-0017): drives a running MissionRuntime by asking a
// pluggable WorkerAdapter to execute ready tasks and a pluggable Evaluator to
// judge submitted attempts. Ships deterministic in-process adapters; external
// DSH subagent/ACP/CLI adapters implement the same small interface later.

export class FunctionWorkerAdapter {
  /** @param {{id?: string, sessionId?: string | ((input: any) => string | null) | null, run: (input: any) => Promise<any> | any}} options */
  constructor(options = {}) {
    if (typeof options.run !== 'function') throw new TypeError('FunctionWorkerAdapter requires run(input)')
    this.id = options.id ?? 'function-worker'
    this.sessionId = options.sessionId ?? null
    this.run = options.run
  }
}

export class FunctionEvaluator {
  /** @param {{id?: string, evaluate: (input: any) => Promise<any> | any}} options */
  constructor(options = {}) {
    if (typeof options.evaluate !== 'function') throw new TypeError('FunctionEvaluator requires evaluate(input)')
    this.id = options.id ?? 'function-evaluator'
    this.evaluate = options.evaluate
  }
}

export class MissionDriver {
  /**
   * @param {{runtime: import('./runtime.js').MissionRuntime, effects?: any, clock?: () => number}} options
   */
  constructor(options = {}) {
    if (!options.runtime) throw new TypeError('MissionDriver requires runtime')
    this.runtime = options.runtime
    this.effects = options.effects ?? options.runtime.effects
    this.clock = options.clock ?? options.runtime.clock ?? Date.now
  }

  /**
   * Claim/execute/evaluate ready tasks until the mission leaves running, no
   * task is ready (waiting on active attempts or blocked), or maxSteps is hit.
   * Worker throws -> failAttempt(retryable unless classification=permanent).
   * Evaluator throws -> recorded as a failed evaluation (retry within limits).
   * @param {string} missionId
   * @param {{worker: FunctionWorkerAdapter, evaluator: FunctionEvaluator, maxSteps?: number, now?: number}} options
   */
  async runUntilIdle(missionId, options = {}) {
    const { worker, evaluator, maxSteps = 200 } = options
    if (!worker || typeof worker.run !== 'function') throw new TypeError('runUntilIdle requires worker.run')
    if (!evaluator || typeof evaluator.evaluate !== 'function') throw new TypeError('runUntilIdle requires evaluator.evaluate')
    const mission = this.runtime.getMission(missionId)
    if (!mission) {
      const error = new Error(`mission not found: ${missionId}`); error.code = 'MISSION_NOT_FOUND'; throw error
    }
    let steps = 0
    let workerRuns = 0
    let evaluations = 0
    let retries = 0
    let workerErrors = 0
    let evaluatorErrors = 0
    const trace = []
    while (steps < maxSteps) {
      const current = this.runtime.getMission(missionId)
      if (current.status !== 'running') break
      const ready = this.runtime.listTasks(missionId).find((task) => task.status === 'ready')
      if (!ready) break
      const sessionId = typeof worker.sessionId === 'function'
        ? worker.sessionId({ missionId, task: structuredClone(ready), runtime: this.runtime })
        : worker.sessionId ?? null
      const handoff = typeof this.runtime.buildHandoffForTask === 'function'
        ? this.runtime.buildHandoffForTask(ready.id, { missionId })
        : null
      const attempt = this.runtime.claimTask(ready.id, { workerId: worker.id ?? 'worker', sessionId, missionId })
      steps++
      workerRuns++
      const startedAt = this.clock()
      let result
      try {
        result = await worker.run({ missionId, task: structuredClone(ready), attempt: structuredClone(attempt), handoff, runtime: this.runtime, effects: this.effects })
      } catch (error) {
        workerErrors++
        const retryable = error?.classification !== 'permanent'
        this.runtime.failAttempt(attempt.id, { epoch: attempt.epoch, reason: error?.message ?? String(error), retryable, at: this.clock() })
        retries++
        trace.push({ taskId: ready.id, attemptId: attempt.id, epoch: attempt.epoch, workerError: error?.message ?? String(error), retryable, durationMs: this.clock() - startedAt })
        continue
      }
      const submitted = this.runtime.submitAttempt(attempt.id, {
        epoch: attempt.epoch,
        output: result?.output ?? null,
        checkpoint: result?.checkpoint ?? null,
        handoff: result?.handoff ?? null,
        at: this.clock(),
      })
      let verdict
      try {
        verdict = await evaluator.evaluate({ missionId, task: structuredClone(ready), attempt: structuredClone(submitted), runtime: this.runtime, effects: this.effects })
      } catch (error) {
        evaluatorErrors++
        this.runtime.recordEvaluation(ready.id, {
          attemptId: attempt.id, epoch: attempt.epoch, evaluatorId: evaluator.id ?? 'evaluator',
          verdict: 'fail', reason: `evaluator error: ${error?.message ?? String(error)}`, at: this.clock(), missionId,
        })
        evaluations++
        retries++
        trace.push({ taskId: ready.id, attemptId: attempt.id, epoch: attempt.epoch, evaluatorError: error?.message ?? String(error), durationMs: this.clock() - startedAt })
        continue
      }
      const normalizedVerdict = verdict?.verdict === 'pass' ? 'pass' : 'fail'
      const evaluation = this.runtime.recordEvaluation(ready.id, {
        attemptId: attempt.id, epoch: attempt.epoch, evaluatorId: evaluator.id ?? 'evaluator',
        verdict: normalizedVerdict, evidence: verdict?.evidence ?? [], reason: verdict?.reason ?? '', at: this.clock(),
        missionId,
      })
      evaluations++
      if (normalizedVerdict !== 'pass') retries++
      trace.push({ taskId: ready.id, attemptId: attempt.id, epoch: attempt.epoch, verdict: normalizedVerdict, evaluationId: evaluation.evaluationId, durationMs: this.clock() - startedAt })
    }
    const finalMission = this.runtime.getMission(missionId)
    return {
      missionId, status: finalMission.status, steps, workerRuns, evaluations, retries, workerErrors, evaluatorErrors,
      maxStepsReached: steps >= maxSteps && finalMission.status === 'running',
      mission: finalMission, trace,
    }
  }
}
