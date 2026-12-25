// SPDX-License-Identifier: MIT
// M2 MissionDriver (ADR-0017): drives a running MissionRuntime by asking a
// pluggable WorkerAdapter to execute ready tasks and a pluggable Evaluator to
// judge submitted attempts. Ships deterministic in-process adapters; external
// DSH subagent/ACP/CLI adapters implement the same small interface later.

import { BestOfNExecutor } from './best-of-n.js'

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
    this.proposalPipeline = options.proposalPipeline ?? null
  }

  _captureFailure(input) {
    if (!this.proposalPipeline || typeof this.proposalPipeline.recordFailure !== 'function') return null
    try { return this.proposalPipeline.recordFailure({ source: 'mission-driver', ...input }) } catch { return null }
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
    let feedbackDeliveries = 0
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
      // ADR-0093: verifier-driven retry — the previous evaluator's structured
      // failure (reason + evidence) is delivered to the next attempt.
      const verificationFeedback = handoff?.failure ?? (handoff?.attemptStatus === 'failed' && handoff?.exitReason ? { attemptId: handoff.fromAttemptId ?? null, reason: handoff.exitReason, evaluationId: null, evidence: [] } : null)
      if (verificationFeedback) feedbackDeliveries++
      steps++
      workerRuns++
      const startedAt = this.clock()
      let result
      try {
        result = await worker.run({ missionId, task: structuredClone(ready), attempt: structuredClone(attempt), handoff, verificationFeedback, runtime: this.runtime, effects: this.effects })
      } catch (error) {
        workerErrors++
        const retryable = error?.classification !== 'permanent'
        this.runtime.failAttempt(attempt.id, { epoch: attempt.epoch, reason: error?.message ?? String(error), retryable, at: this.clock() })
        this._captureFailure({ missionId, taskId: ready.id, attemptId: attempt.id, reason: error?.message ?? String(error), evidence: [{ ref: `attempt:${attempt.id}`, retryable, category: 'worker-error' }], targetVersion: worker.id ?? null, taskGoal: ready.goal })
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
        this._captureFailure({ missionId, taskId: ready.id, attemptId: attempt.id, reason: error?.message ?? String(error), evidence: [{ ref: `attempt:${attempt.id}`, category: 'evaluator-error' }], targetVersion: evaluator.id ?? null, taskGoal: ready.goal })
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
      if (normalizedVerdict !== 'pass') { retries++; this._captureFailure({ missionId, taskId: ready.id, attemptId: attempt.id, reason: verdict?.reason ?? `evaluation verdict ${normalizedVerdict}`, evidence: verdict?.evidence ?? [], targetVersion: evaluator.id ?? null, taskGoal: ready.goal }) }
      trace.push({ taskId: ready.id, attemptId: attempt.id, epoch: attempt.epoch, verdict: normalizedVerdict, evaluationId: evaluation.evaluationId, durationMs: this.clock() - startedAt })
    }
    const finalMission = this.runtime.getMission(missionId)
    return {
      missionId, status: finalMission.status, steps, workerRuns, evaluations, retries, workerErrors, evaluatorErrors, feedbackDeliveries,
      maxStepsReached: steps >= maxSteps && finalMission.status === 'running',
      mission: finalMission, trace,
    }
  }

  /**
   * M3 parallel DAG driver (ADR-0032): run ready tasks concurrently up to
   * `concurrency`. Dependencies are already enforced by MissionRuntime
   * (task becomes ready only after all deps are done); after one pipeline
   * settles this loop launches newly unblocked tasks. Each task pipeline is
   * the same claim -> worker.run -> submit -> evaluator.evaluate ->
   * recordEvaluation sequence as runUntilIdle, so leases/epoch fencing,
   * retries, handoffs and evidence remain authoritative in the runtime.
   * @param {string} missionId
   * @param {{worker: FunctionWorkerAdapter, evaluator: FunctionEvaluator, concurrency?: number, maxSteps?: number}} options
   */
  async runParallel(missionId, options = {}) {
    const { worker, evaluator, maxSteps = 200 } = options
    const concurrency = Number.isInteger(options.concurrency) && options.concurrency > 0 ? options.concurrency : 4
    if (!worker || typeof worker.run !== 'function') throw new TypeError('runParallel requires worker.run')
    if (!evaluator || typeof evaluator.evaluate !== 'function') throw new TypeError('runParallel requires evaluator.evaluate')
    const mission = this.runtime.getMission(missionId)
    if (!mission) {
      const error = new Error(`mission not found: ${missionId}`); error.code = 'MISSION_NOT_FOUND'; throw error
    }
    let steps = 0; let workerRuns = 0; let evaluations = 0; let retries = 0; let workerErrors = 0; let evaluatorErrors = 0; let driverErrors = 0; let maxConcurrent = 0; let feedbackDeliveries = 0
    const trace = []
    const active = new Map() // taskId -> promise
    const mergeCandidates = []
    const launch = (ready) => {
      let attempt
      let handoff = null
      try {
        const sessionId = typeof worker.sessionId === 'function'
          ? worker.sessionId({ missionId, task: structuredClone(ready), runtime: this.runtime })
          : worker.sessionId ?? null
        handoff = typeof this.runtime.buildHandoffForTask === 'function' ? this.runtime.buildHandoffForTask(ready.id, { missionId }) : null
        attempt = this.runtime.claimTask(ready.id, {
          workerId: typeof worker.workerIdFor === 'function' ? worker.workerIdFor({ missionId, task: structuredClone(ready), runtime: this.runtime }) : (worker.id ?? 'worker'),
          sessionId, missionId,
        })
        steps++; workerRuns++
      } catch (error) {
        driverErrors++
        trace.push({ taskId: ready.id, driverError: error?.message ?? String(error), code: error?.code })
        return Promise.resolve()
      }
      const verificationFeedback = handoff?.failure ?? (handoff?.attemptStatus === 'failed' && handoff?.exitReason ? { attemptId: handoff.fromAttemptId ?? null, reason: handoff.exitReason, evaluationId: null, evidence: [] } : null)
      if (verificationFeedback) feedbackDeliveries++
      const startedAt = this.clock()
      const pipeline = (async () => {
        try {
          let result
          try {
            result = await worker.run({ missionId, task: structuredClone(ready), attempt: structuredClone(attempt), handoff, verificationFeedback, runtime: this.runtime, effects: this.effects })
          } catch (error) {
            workerErrors++
            const retryable = error?.classification !== 'permanent'
            this.runtime.failAttempt(attempt.id, { epoch: attempt.epoch, reason: error?.message ?? String(error), retryable, at: this.clock() })
            this._captureFailure({ missionId, taskId: ready.id, attemptId: attempt.id, reason: error?.message ?? String(error), evidence: [{ ref: `attempt:${attempt.id}`, retryable, category: 'worker-error' }], targetVersion: worker.id ?? null, taskGoal: ready.goal })
            retries++
            trace.push({ taskId: ready.id, attemptId: attempt.id, epoch: attempt.epoch, workerError: error?.message ?? String(error), retryable, durationMs: this.clock() - startedAt })
            return
          }
          const submitted = this.runtime.submitAttempt(attempt.id, {
            epoch: attempt.epoch, output: result?.output ?? null, checkpoint: result?.checkpoint ?? null, handoff: result?.handoff ?? null, at: this.clock(),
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
            this._captureFailure({ missionId, taskId: ready.id, attemptId: attempt.id, reason: error?.message ?? String(error), evidence: [{ ref: `attempt:${attempt.id}`, category: 'evaluator-error' }], targetVersion: evaluator.id ?? null, taskGoal: ready.goal })
            evaluations++; retries++
            trace.push({ taskId: ready.id, attemptId: attempt.id, epoch: attempt.epoch, evaluatorError: error?.message ?? String(error), durationMs: this.clock() - startedAt })
            return
          }
          const normalizedVerdict = verdict?.verdict === 'pass' ? 'pass' : 'fail'
          const evaluation = this.runtime.recordEvaluation(ready.id, {
            attemptId: attempt.id, epoch: attempt.epoch, evaluatorId: evaluator.id ?? 'evaluator',
            verdict: normalizedVerdict, evidence: verdict?.evidence ?? [], reason: verdict?.reason ?? '', at: this.clock(), missionId,
          })
          evaluations++; if (normalizedVerdict !== 'pass') { retries++; this._captureFailure({ missionId, taskId: ready.id, attemptId: attempt.id, reason: verdict?.reason ?? `evaluation verdict ${normalizedVerdict}`, evidence: verdict?.evidence ?? [], targetVersion: evaluator.id ?? null, taskGoal: ready.goal }) }
          trace.push({ taskId: ready.id, attemptId: attempt.id, epoch: attempt.epoch, verdict: normalizedVerdict, evaluationId: evaluation.evaluationId, durationMs: this.clock() - startedAt })
          if (normalizedVerdict === 'pass' && options.mergeQueue && result?.output) {
            const ref = result.output.branch ?? result.output.commit
            if (typeof ref === 'string' && ref) mergeCandidates.push({ id: `${ready.id}:${attempt.id}`, ref, taskId: ready.id, attemptId: attempt.id })
          }
        } catch (error) {
          driverErrors++
          trace.push({ taskId: ready.id, attemptId: attempt.id, epoch: attempt.epoch, driverError: error?.message ?? String(error), code: error?.code, durationMs: this.clock() - startedAt })
        } finally {
          active.delete(ready.id)
        }
      })()
      active.set(ready.id, pipeline)
      return pipeline
    }
    while (steps < maxSteps) {
      const current = this.runtime.getMission(missionId)
      if (current.status !== 'running') break
      const ready = this.runtime.listTasks(missionId).filter((task) => task.status === 'ready')
      let launched = 0
      for (const task of ready) {
        if (active.size >= concurrency || steps >= maxSteps) break
        // Re-read status: a previous launch in this batch cannot affect a
        // different task, but a concurrent external actor could.
        if (this.runtime.getMission(missionId)?.status !== 'running') break
        launch(task); launched++
        maxConcurrent = Math.max(maxConcurrent, active.size)
      }
      if (active.size === 0) break
      await Promise.race(active.values())
    }
    if (active.size > 0) await Promise.allSettled(active.values())
    let merge = null
    if (options.mergeQueue && mergeCandidates.length > 0) {
      for (const candidate of mergeCandidates) options.mergeQueue.enqueue(candidate)
      merge = await options.mergeQueue.drain({ resolve: typeof options.resolveMergeConflict === 'function' ? options.resolveMergeConflict : null })
    }
    const finalMission = this.runtime.getMission(missionId)
    return {
      missionId, status: finalMission.status, steps, workerRuns, evaluations, retries, workerErrors, evaluatorErrors, driverErrors, feedbackDeliveries,
      maxConcurrent, concurrency,
      maxStepsReached: steps >= maxSteps && finalMission.status === 'running',
      mergeResults: merge?.results ?? [], mergePending: merge?.pending ?? 0,
      mission: finalMission, trace,
    }
  }

  /**
   * ADR-0094: run a best-of-N round for one ready task. N isolated candidate
   * attempts are executed and verified by the independent evaluator; a passing
   * candidate (highest score if provided, otherwise first pass) is selected,
   * recorded as the task's authoritative attempt/evaluation, and losing
   * candidate worktrees are cleaned up. The selected output carries its
   * branch/commit/worktreePath for a caller (e.g. AutoPilotRunner) to merge.
   * @param {string} missionId
   * @param {{worker: any, evaluator: any, candidates?: number, concurrency?: number, budget?: {maxCandidates?: number, maxCostMicros?: number}, worktrees?: any, taskId?: string|null, baseRef?: string, stopOnPass?: boolean, executor?: any}} options
   */
  async runBestOfN(missionId, options = {}) {
    const { worker, evaluator, candidates = 3, concurrency = 2, budget = {}, worktrees = null, taskId = null, baseRef = 'HEAD', stopOnPass = true, executor = null } = options
    if (!worker || typeof worker.run !== 'function') throw new TypeError('runBestOfN requires worker.run')
    if (!evaluator || typeof evaluator.evaluate !== 'function') throw new TypeError('runBestOfN requires evaluator.evaluate')
    const mission = this.runtime.getMission(missionId)
    if (!mission) { const error = new Error(`mission not found: ${missionId}`); error.code = 'MISSION_NOT_FOUND'; throw error }
    if (mission.status !== 'running') return { missionId, taskId, status: mission.status, skipped: true, skipReason: 'mission-not-running', trials: [], selected: null }
    const ready = this.runtime.listTasks(missionId).filter((task) => task.status === 'ready' && (taskId == null || task.id === taskId))[0]
    if (!ready) return { missionId, taskId, status: mission.status, skipped: true, skipReason: 'no-ready-task', trials: [], selected: null }
    const handoff = typeof this.runtime.buildHandoffForTask === 'function' ? this.runtime.buildHandoffForTask(ready.id, { missionId }) : null
    const runner = executor ?? new BestOfNExecutor({ runtime: this.runtime, clock: this.clock })
    const outcome = await runner.run({ missionId, task: ready, worker, evaluator, candidates, concurrency, budget, worktrees, baseRef, handoff, stopOnPass, onCandidate: options.onCandidate })
    const chosenTrial = outcome.trials.find((t) => outcome.selected && t.index === outcome.selected.index) ?? null
    if (!chosenTrial) {
      const finalMission = this.runtime.getMission(missionId)
      return { missionId, taskId: ready.id, status: finalMission.status, skipped: false, steps: 0, candidateRuns: outcome.trials.length, ...outcome, feedbackDeliveries: 0, mission: finalMission }
    }
    const sessionId = typeof worker.sessionId === 'function' ? worker.sessionId({ missionId, task: structuredClone(ready), runtime: this.runtime }) : worker.sessionId ?? null
    const attempt = this.runtime.claimTask(ready.id, { workerId: worker.id ?? 'worker', sessionId, missionId })
    const submitted = this.runtime.submitAttempt(attempt.id, { epoch: attempt.epoch, output: chosenTrial.output, checkpoint: chosenTrial.checkpoint ?? chosenTrial.output?.checkpoint ?? null, handoff: chosenTrial.handoff ?? chosenTrial.output?.handoff ?? null, at: this.clock() })
    const normalizedVerdict = chosenTrial.verdict === 'pass' ? 'pass' : 'fail'
    const evaluation = this.runtime.recordEvaluation(ready.id, {
      attemptId: attempt.id, epoch: attempt.epoch, evaluatorId: evaluator.id ?? chosenTrial.evaluatorId ?? 'evaluator',
      verdict: normalizedVerdict, evidence: normalizedVerdict === 'pass' ? chosenTrial.evidence : (chosenTrial.evidence ?? []),
      reason: chosenTrial.reason ?? '', at: this.clock(), missionId,
    })
    if (normalizedVerdict !== 'pass') this._captureFailure({ missionId, taskId: ready.id, attemptId: attempt.id, reason: chosenTrial.reason ?? 'best-of-n: no candidate passed', evidence: chosenTrial.evidence ?? [], targetVersion: evaluator.id ?? null, taskGoal: ready.goal })
    const finalMission = this.runtime.getMission(missionId)
    const trace = outcome.trials.map((t) => ({ taskId: ready.id, attemptId: t.candidateId, candidateIndex: t.index, verdict: t.verdict, score: t.score, reason: t.reason, branch: t.branch ?? null, commit: t.commit ?? null, durationMs: t.durationMs, costMicros: t.costMicros }))
    return {
      missionId, taskId: ready.id, status: finalMission.status, skipped: false, steps: 1, candidateRuns: outcome.trials.length, evaluations: outcome.trials.filter((t) => t.evaluated).length,
      candidatesRequested: outcome.candidatesRequested, candidatesStarted: outcome.candidatesStarted, concurrency: outcome.concurrency,
      feedbackDeliveries: handoff?.failure ? outcome.trials.filter((t) => t.workerCalled).length : 0,
      evaluationId: evaluation.evaluationId, attemptId: attempt.id, epoch: attempt.epoch, verdict: normalizedVerdict,
      selected: outcome.selected, passing: outcome.passing, bestPass: outcome.bestPass, trials: outcome.trials, stopReason: outcome.stopReason, exhausted: outcome.exhausted, stoppedEarly: outcome.stoppedEarly, spentCostMicros: outcome.spentCostMicros, cleaned: outcome.cleaned, elapsedMs: outcome.elapsedMs,
      mission: finalMission, trace, workerRuns: outcome.trials.filter((t) => t.workerCalled).length, retries: outcome.trials.length > 1 ? outcome.trials.length - 1 : 0,
    }
  }
}
