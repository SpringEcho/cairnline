// SPDX-License-Identifier: MIT
// ADR-0094: Best-of-N executor.
//
// Runs up to N isolated candidate attempts for one verifiable task, evaluates
// each candidate with the independent evaluator, selects a passing candidate
// (highest numeric score when the evaluator provides one) and enforces
// candidate/concurrency/cost caps. Candidate worktrees are provided by an
// injected WorktreeManager; losing worktrees are removed while the selected
// candidate's branch/worktree is kept for integration.
import crypto from 'node:crypto'
import path from 'node:path'

const clampInt = (value, min, max, fallback) => {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.max(min, Math.min(max, Math.trunc(n)))
}
const costOf = (result, verdict) => {
  for (const v of [verdict?.costMicros, result?.costMicros, result?.usage?.costMicros, result?.cost?.micros]) if (typeof v === 'number' && Number.isFinite(v) && v > 0) return v
  return 0
}
const enrichOutput = (output, wt, committed) => {
  if (wt) {
    const extra = { branch: committed?.branch ?? wt.branch, commit: committed?.commit ?? null, worktreePath: wt.path, candidateAttemptId: wt.attemptId }
    return output && typeof output === 'object' && !Array.isArray(output) ? { ...output, ...extra } : { value: output ?? null, ...extra }
  }
  return output ?? null
}
const compactVerdict = (verdict) => ({
  verdict: verdict?.verdict === 'pass' ? 'pass' : 'fail',
  reason: String(verdict?.reason ?? ''),
  evidence: Array.isArray(verdict?.evidence) ? verdict.evidence : [],
  score: typeof verdict?.score === 'number' && Number.isFinite(verdict.score) ? verdict.score : null,
  evaluatorId: verdict?.evaluatorId ?? null,
})

export class BestOfNExecutor {
  /** @param {{runtime?: any, clock?: () => number, idFactory?: () => string}} [options] */
  constructor({ runtime = null, clock = () => Date.now(), idFactory = null } = {}) {
    this.runtime = runtime
    this.clock = clock
    this.idFactory = idFactory
  }

  /**
   * @param {{missionId?: string|null, task: any, worker: any, evaluator: any, candidates?: number, concurrency?: number, budget?: {maxCandidates?: number, maxCostMicros?: number}, worktrees?: any, baseRef?: string, handoff?: any, onCandidate?: (trial: any) => void}} options
   */
  async run(options = {}) {
    const { missionId = null, task, worker, evaluator, budget = {}, worktrees = null, baseRef = 'HEAD', handoff = null, onCandidate = null } = options
    if (!task || typeof task !== 'object') throw new TypeError('BestOfNExecutor.run requires task')
    if (!worker || typeof worker.run !== 'function') throw new TypeError('BestOfNExecutor.run requires worker.run')
    if (!evaluator || typeof evaluator.evaluate !== 'function') throw new TypeError('BestOfNExecutor.run requires evaluator.evaluate')
    const requested = clampInt(options.candidates, 1, 9, 3)
    const maxCandidates = budget.maxCandidates != null ? clampInt(budget.maxCandidates, 1, 9, requested) : requested
    const totalCandidates = Math.min(requested, maxCandidates)
    const concurrency = clampInt(options.concurrency, 1, Math.max(1, totalCandidates), 2)
    const maxCostMicros = typeof budget.maxCostMicros === 'number' && Number.isFinite(budget.maxCostMicros) && budget.maxCostMicros >= 0 ? budget.maxCostMicros : null
    const runTag = crypto.randomBytes(3).toString('hex')
    const trials = []
    let spentCostMicros = 0
    let stopReason = null
    let selected = null
    const startedAt = this.clock()

    const runCandidate = async (index) => {
      const candidateNo = index + 1
      const attemptId = this.idFactory ? String(this.idFactory(candidateNo)) : `${task.id}-bon-${runTag}-${candidateNo}`
      let wt = null; let worktreeCreateError = null
      let started = this.clock()
      if (worktrees) {
        try { wt = worktrees.create({ taskId: task.id, attemptId, baseRef, branch: `cairnline/bon-${attemptId}` }) } catch (error) { wt = null; worktreeCreateError = error?.message ?? String(error) }
      }
      const attempt = { id: attemptId, epoch: 1, taskId: task.id, missionId, status: 'candidate', candidateIndex: index, candidateTotal: totalCandidates }
      const verificationFeedback = handoff?.failure ?? null
      const input = { missionId, task: structuredClone(task), attempt, candidate: { index, number: candidateNo, total: totalCandidates }, cwd: wt?.path, worktreePath: wt?.path ?? null, branch: wt?.branch ?? null, handoff, verificationFeedback, runtime: this.runtime, effects: this.runtime?.effects }
      let result = null; let workerError = worktreeCreateError ? `worktree create failed: ${worktreeCreateError}` : null
      let workerCalled = false; let evaluated = false
      if (!workerError) { workerCalled = true; try { result = await worker.run(input) } catch (error) { workerError = error?.message ?? String(error) } }
      let committed = null; let output = null
      if (wt) {
        if (!workerError) {
          try { committed = worktrees.commitWorktree(wt.path, `cairnline best-of-n ${task.id} candidate ${candidateNo}`) } catch (error) { workerError = workerError ?? `commit failed: ${error?.message ?? error}` }
        }
        output = workerError ? null : enrichOutput(result?.output ?? null, wt, committed)
      } else {
        output = workerError ? null : (result?.output ?? null)
      }
      let verdict = null; let evaluatorError = null
      if (!workerError) {
        const candidateAttempt = { id: attemptId, epoch: 1, taskId: task.id, missionId, status: 'submitted', output, submittedAt: this.clock(), candidateIndex: index }
        try { verdict = await evaluator.evaluate({ missionId, task: structuredClone(task), attempt: candidateAttempt, candidate: { index, number: candidateNo, total: totalCandidates }, worktreePath: wt?.path ?? null, branch: wt?.branch ?? null, baseRef, runtime: this.runtime, effects: this.runtime?.effects }); evaluated = true } catch (error) { evaluatorError = error?.message ?? String(error) }
      }
      const normalized = workerError ? { verdict: 'fail', reason: `worker error: ${workerError}`, evidence: [], score: null, evaluatorId: null }
        : evaluatorError ? { verdict: 'fail', reason: `evaluator error: ${evaluatorError}`, evidence: [], score: null, evaluatorId: null }
        : compactVerdict(verdict)
      const costMicros = costOf(result, verdict)
      spentCostMicros += costMicros
      const trial = {
        index, candidateNo, candidateId: attemptId, status: normalized.verdict, verdict: normalized.verdict,
        reason: normalized.reason, evidence: normalized.evidence, score: normalized.score, evaluatorId: normalized.evaluatorId ?? (evaluator.id ?? 'evaluator'),
        output, checkpoint: result?.checkpoint ?? null, handoff: result?.handoff ?? null,
        workerError, evaluatorError, workerCalled, evaluated, branch: wt?.branch ?? (output && typeof output === 'object' ? output.branch ?? null : null),
        commit: committed?.commit ?? null, changed: committed?.changed ?? null, worktreePath: wt?.path ?? null,
        costMicros, durationMs: Math.max(0, this.clock() - started),
      }
      trials.push(trial)
      if (typeof onCandidate === 'function') { try { onCandidate(trial) } catch { /* callback must not break execution */ } }
      return trial
    }

    // Bounded batches: stop launching new candidates as soon as a batch yields
    // a pass (when stopOnPass, default true) or the cost cap is reached.
    const stopOnPass = options.stopOnPass !== false
    for (let start = 0; start < totalCandidates; start += concurrency) {
      if (maxCostMicros != null && spentCostMicros >= maxCostMicros) { stopReason = 'cost-cap'; break }
      const batch = []
      for (let i = start; i < Math.min(start + concurrency, totalCandidates); i++) batch.push(runCandidate(i))
      const batchTrials = await Promise.all(batch)
      const passing = batchTrials.filter((t) => t.verdict === 'pass')
      if (passing.length > 0) {
        if (stopOnPass && start + concurrency < totalCandidates) { stopReason = 'passed-early'; break }
        if (stopOnPass) { stopReason = 'passed'; break }
      }
      if (maxCostMicros != null && spentCostMicros >= maxCostMicros) { stopReason = 'cost-cap'; break }
    }
    // Select globally across all completed trials: highest evaluator score among
    // passing candidates (stable order for ties: lowest candidate index). With
    // stopOnPass=false and concurrency < candidates this must not be limited to
    // the last batch. If none passed, record the best-ranked failure instead.
    const passing = trials.filter((t) => t.verdict === 'pass')
    if (passing.length > 0) {
      selected = [...passing].sort((a, b) => (b.score ?? -Infinity) - (a.score ?? -Infinity) || a.index - b.index)[0]
      if (!stopReason) stopReason = stopOnPass ? 'passed' : 'all-candidates'
    } else {
      const fails = trials.filter((t) => t.verdict !== 'pass')
      if (fails.length) selected = [...fails].sort((a, b) => (b.score ?? -Infinity) - (a.score ?? -Infinity) || a.index - b.index)[0]
      if (!stopReason) stopReason = 'no-passing-candidate'
    }
    const winner = trials.find((t) => t.verdict === 'pass' && selected && t.index === selected.index) ?? null
    // Clean up losing candidate worktrees (keep the selected candidate's).
    const cleaned = []
    if (worktrees) {
      for (const t of trials) {
        if (!t.worktreePath) continue
        if (selected && selected.verdict === 'pass' && t.index === selected.index) continue
        try {
          const ok = worktrees.remove(t.worktreePath)
          let branchDeleted = false
          if (t.branch && typeof worktrees.deleteBranch === 'function') { try { branchDeleted = worktrees.deleteBranch(t.branch) } catch { branchDeleted = false } }
          cleaned.push({ index: t.index, removed: ok, branch: t.branch ?? null, branchDeleted })
        } catch { cleaned.push({ index: t.index, removed: false, branch: t.branch ?? null, branchDeleted: false }) }
      }
    }
    return {
      missionId, taskId: task.id, candidatesRequested: requested, candidatesStarted: trials.length, concurrency,
      selected: selected ? { index: selected.index, candidateId: selected.candidateId, verdict: selected.verdict, score: selected.score, branch: selected.branch ?? null, commit: selected.commit ?? null, worktreePath: selected.worktreePath ?? null, reason: selected.reason } : null,
      passing: winner !== null, bestPass: winner ? { index: winner.index, candidateId: winner.candidateId, score: winner.score, branch: winner.branch ?? null, commit: winner.commit ?? null } : null,
      trials, spentCostMicros, stopReason, exhausted: trials.length >= totalCandidates, stoppedEarly: stopReason === 'passed-early' || stopReason === 'passed' || stopReason === 'cost-cap',
      cleaned, elapsedMs: Math.max(0, this.clock() - startedAt),
    }
  }
}
