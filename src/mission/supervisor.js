// SPDX-License-Identifier: MIT
// M2 MissionSupervisor (ADR-0025): explicit/background scheduling loop over
// MissionRuntime. Each tick recovers orphaned leases, auto-resumes missions
// that were blocked by budget exhaustion when the bound bucket has headroom
// again, and optionally drives runnable missions with a worker/evaluator pair.
// Blocking for non-budget reasons (needs-human, policy-denied, ...) is never
// auto-resumed here.

import { MissionDriver } from './driver.js'
import fs from 'node:fs'
import path from 'node:path'

const BUDGET_BLOCK_REASONS = new Set(['evaluator-budget-exhausted', 'budget-exhausted'])

export class MissionSupervisor {
  /**
   * @param {{runtime: import('./runtime.js').MissionRuntime, coordinator?: any, driver?: MissionDriver, clock?: () => number, maxSteps?: number}} options
   */
  constructor(options = {}) {
    if (!options.runtime) throw new TypeError('MissionSupervisor requires runtime')
    this.runtime = options.runtime
    this.coordinator = options.coordinator ?? options.runtime.budgetCoordinator ?? null
    this.ledger = this.coordinator?.ledger ?? null
    this.clock = options.clock ?? options.runtime.clock ?? Date.now
    this.driver = options.driver ?? new MissionDriver({ runtime: this.runtime, clock: this.clock })
    this.maxSteps = options.maxSteps ?? 200
    this.worktreeManager = options.worktreeManager ?? null
    this.worktreeMaxAgeMs = Number.isFinite(options.worktreeMaxAgeMs) ? options.worktreeMaxAgeMs : 0
    this.deleteWorktreeBranches = options.deleteWorktreeBranches !== false
    this.lockFile = options.lockFile ?? null
    this.lockStaleMs = Number.isFinite(options.lockStaleMs) ? options.lockStaleMs : 60000
    this._heldLock = null
    this._timer = null
  }

  /** Whether a budget-blocked mission's failing bucket now has headroom (or is unlimited). */
  budgetRecovered(mission) {
    if (!mission || mission.status !== 'blocked') return false
    if (!BUDGET_BLOCK_REASONS.has(mission.blockedReason)) return false
    const details = mission.blockedDetails
    if (!details || typeof details.scopeAccountId !== 'string' || typeof details.bucket !== 'string') return false
    if (!this.ledger || !this.ledger.hasAccount(details.scopeAccountId)) return false
    const status = this.ledger.status(details.scopeAccountId)
    const limit = status.limits?.[details.bucket]
    if (limit === undefined) return true
    const remaining = status.remaining?.[details.bucket]
    return typeof remaining === 'number' && remaining > 0
  }

  /**
   * One scheduling pass. With worker+evaluator supplied, running missions are
   * driven to completion/idle via MissionDriver after recovery/resume.
   * @param {{worker?: any, evaluator?: any, maxSteps?: number, now?: number}} [options]
   */
  async tick(options = {}) {
    const now = Number.isFinite(options.now) ? options.now : this.clock()
    // ADR-0050: refresh the held lock directory mtime on every tick so a
    // long-running owner is not mistaken for a crashed one (lock heartbeat).
    if (this._heldLock) { try { const stamp = new Date(); fs.utimesSync(this._heldLock, stamp, stamp) } catch { /* lock may have been removed */ } }
    const recovered = this.runtime.recoverOrphans({ now })
    // ADR-0039: periodic stale-worker worktree cleanup. Active attempt ids
    // (after orphan recovery) are always protected; integration worktree and
    // the primary checkout are never touched by WorktreeManager.pruneStale.
    let prunedWorktrees = null
    if (this.worktreeManager) {
      const activeIds = [...this.runtime.attempts.values()].filter((a) => a.status === 'active').map((a) => a.id)
      const pruned = this.worktreeManager.pruneStale({ activeIds, now, maxAgeMs: this.worktreeMaxAgeMs, deleteBranches: this.deleteWorktreeBranches })
      prunedWorktrees = { removed: pruned.removed.length, kept: pruned.kept.length, removedIds: pruned.removed.map((r) => r.attemptId), keptItems: pruned.kept }
    }
    const resumed = []
    const driven = []
    const errors = []
    const maxSteps = options.maxSteps ?? this.maxSteps
    for (const listed of this.runtime.listMissions()) {
      let mission = this.runtime.getMission(listed.id)
      if (!mission) continue
      if (mission.status === 'blocked' && this.budgetRecovered(mission)) {
        try {
          mission = this.runtime.resumeMission(mission.id, { expectedRevision: mission.revision, at: now })
          resumed.push(mission.id)
        } catch (error) {
          errors.push({ missionId: mission.id, phase: 'resume', message: error?.message ?? String(error), code: error?.code })
          continue
        }
      }
      if (options.worker && options.evaluator && mission.status === 'running') {
        try {
          const result = await this.driver.runUntilIdle(mission.id, { worker: options.worker, evaluator: options.evaluator, maxSteps })
          driven.push({ missionId: mission.id, status: result.status, steps: result.steps, workerRuns: result.workerRuns, evaluations: result.evaluations })
        } catch (error) {
          errors.push({ missionId: mission.id, phase: 'drive', message: error?.message ?? String(error), code: error?.code })
        }
      }
    }
    return { recovered: recovered.recovered, recoveredAttemptIds: recovered.attemptIds, resumed, driven, prunedWorktrees, errors, at: now }
  }

  /**
   * Start a background interval that calls tick(). The timer is unref'd so it
   * never keeps a Node process alive by itself. Caller owns worker/evaluator.
   * @param {{intervalMs?: number, worker?: any, evaluator?: any, maxSteps?: number}} [options]
   */
  start(options = {}) {
    if (this._timer) return false
    const lockFile = options.lockFile ?? this.lockFile
    if (lockFile) {
      const resolved = path.resolve(lockFile)
      try {
        fs.mkdirSync(path.dirname(resolved), { recursive: true })
        try { fs.mkdirSync(resolved) } catch (error) {
          if (error?.code !== 'EEXIST') throw error
          // Stale-lock recovery: a crashed owner's lock directory older than
          // lockStaleMs is reclaimed; a fresh lock is respected.
          let stale = false
          try { stale = Date.now() - fs.statSync(resolved).mtimeMs > this.lockStaleMs } catch { stale = false }
          if (!stale) return false
          fs.rmSync(resolved, { recursive: true, force: true })
          fs.mkdirSync(resolved)
        }
        fs.writeFileSync(path.join(resolved, 'owner'), `${process.pid}\n`, 'utf8')
        this._heldLock = resolved
      } catch (error) {
        if (error?.code === 'EEXIST') return false
        throw error
      }
    }
    const intervalMs = Math.max(100, Number.isFinite(options.intervalMs) ? options.intervalMs : 30_000)
    try {
      this._timer = setInterval(() => {
        void this.tick({ worker: options.worker, evaluator: options.evaluator, maxSteps: options.maxSteps }).catch(() => {})
      }, intervalMs)
      this._timer.unref?.()
      return true
    } catch (error) {
      this._releaseLock()
      throw error
    }
  }

  stop() {
    let stopped = false
    if (this._timer) { clearInterval(this._timer); this._timer = null; stopped = true }
    if (this._heldLock) { this._releaseLock(); stopped = true }
    return stopped
  }

  _releaseLock() {
    if (!this._heldLock) return
    try { fs.rmSync(this._heldLock, { recursive: true, force: true }) } catch { /* best effort */ }
    this._heldLock = null
  }
}
