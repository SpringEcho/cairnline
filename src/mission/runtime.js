// SPDX-License-Identifier: MIT
// M2 Mission Runtime — first durable slice (ADR-0016).
// Event-sourced, single-writer mission coordinator: Mission/Task/Attempt state
// machine, DAG readiness, lease/fencing, independent evaluation records,
// bounded retries and crash recovery from the append-only JSONL log.
// Worker execution, merge queues, effect ledger and containers are later slices.
//
// ADR-0084 hardening:
// - Every worker/attempt-driven write validates the attempt epoch (the fencing
//   token issued at claim time). Stale/missing/mismatched epochs throw
//   FENCING_REJECTED before any state change or JSONL append.
// - Every attempt-scoped event carries `epoch` (and `attemptId`/`taskId`), and
//   the same fence is re-checked at append time, including direct appends made
//   through the shared log by the EffectLedger.
// - A runtime opened on a file/dataDir lazily acquires the single-writer
//   instance lock on first write (lock anchored next to the JSONL log as
//   `<logDir>/.locks/runtime.lock`). Read-only projections replay without a
//   lock; `readOnly:true` gives a view that can never write; `lock:false` is
//   the explicit opt-out. The lock is re-asserted before every append; a lost or
//   taken-over lock throws INSTANCE_LOCK_LOST and nothing is written.

import path from 'node:path'
import { JsonlLog } from '../core/jsonl-log.js'
import { acquireInstanceLock } from '../core/instance-lock.js'
import { newId } from '../core/util.js'
import { EffectLedger } from './effect-ledger.js'
import { buildHandoff } from './handoff.js'
import { verifyGitCommit } from './workspace.js'

const TERMINAL_MISSION = new Set(['completed', 'failed', 'cancelled'])
const ACTIVE_ATTEMPT = new Set(['starting', 'active'])

/** Canonical fencing rejection code for stale/missing/mismatched attempt epochs. */
export const FENCING_REJECTED = 'FENCING_REJECTED'
/** Code for writes attempted through a `readOnly:true` projection. */
export const READ_ONLY_CODE = 'READ_ONLY'

// Events that are driven by an attempt/worker and therefore must carry a valid
// fencing epoch both when emitted by MissionRuntime and when appended directly
// to the shared JSONL log (e.g. by EffectLedger or a buggy caller).
const FENCED_EVENT_TYPES = new Set([
  'attempt.started', 'attempt.heartbeat', 'attempt.session_bound', 'attempt.submitted',
  'attempt.failed', 'attempt.orphaned', 'attempt.cancelled', 'task.verifying', 'evaluation.recorded',
])

function failure(code, message) {
  const error = new Error(message)
  error.code = code
  return error
}

function fencingError(message, details = {}) {
  const error = new Error(message)
  error.code = FENCING_REJECTED
  for (const [key, value] of Object.entries(details)) if (value !== undefined) error[key] = value
  return error
}

export class MissionRuntime {
  /**
   * @param {{file?: string|null, log?: JsonlLog|null, dataDir?: string|null, budgetCoordinator?: any, leaseTtlMs?: number, clock?: () => number,
   *   readOnly?: boolean, lock?: boolean, lockDir?: string, lockName?: string, lockStaleMs?: number, samePidTakeover?: boolean}} [options]
   */
  constructor(options = {}) {
    this.clock = options.clock ?? Date.now
    this.log = options.log ?? (options.file ? new JsonlLog(options.file) : null)
    this.readOnly = options.readOnly === true
    // Single-writer lock (ADR-0084). Default: enabled, acquired lazily on the
    // first write so read-only projections (dashboard, replay-only scripts) are
    // never blocked. `lock:false` is the explicit unsafe opt-out.
    this.lockEnabled = options.lock !== false && options.lock !== null
    this._lockDirOption = options.lockDir ?? null
    this._lockName = options.lockName ?? 'runtime'
    this._lockStaleMs = Number.isFinite(options.lockStaleMs) ? options.lockStaleMs : 120_000
    this._samePidTakeover = options.samePidTakeover !== false
    this._dataDir = options.dataDir ?? null
    /** @type {null | ReturnType<typeof acquireInstanceLock>} */
    this._lock = null
    this._lastHeartbeatAt = 0
    this._closed = false
    this.budgetCoordinator = options.budgetCoordinator ?? null
    this.leaseTtlMs = options.leaseTtlMs ?? 120_000
    this.artifacts = options.artifacts ?? options.artifactStore ?? null
    this.workspaceVerifier = typeof options.workspaceVerifier === 'function'
      ? options.workspaceVerifier
      : options.workspaceDir ? (commit) => verifyGitCommit(options.workspaceDir, commit) : null
    // Effect records may share the mission JSONL log; MissionRuntime ignores
    // effect.* events during its own projection replay.
    this.effects = options.effectLedger ?? new EffectLedger({ log: this.log, clock: this.clock })
    /** @type {Map<string, any>} */
    this.missions = new Map()
    /** @type {Map<string, any>} */
    this.tasks = new Map()
    /** @type {Map<string, any>} */
    this.attempts = new Map()
    /** @type {Map<string, any>} */
    this.evaluations = new Map()
    // The guard is installed on the log itself so every append through it
    // (MissionRuntime events AND EffectLedger's effect.* events sharing the
    // log) re-checks fencing and lock ownership before bytes hit the file.
    if (this.log && typeof this.log.setWriteGuard === 'function') {
      this.log.setWriteGuard((type, data) => this._beforeLogWrite(type, data))
    }
    if (this.log) for (const event of this.log.events()) this._apply(event.type, event.data)
  }

  _taskKey(missionId, taskId) { return `${missionId}:${taskId}` }
  _getTask(missionId, taskId) { return this.tasks.get(this._taskKey(missionId, taskId)) }

  _append(type, data) {
    if (this.readOnly) throw failure(READ_ONLY_CODE, `runtime is read-only; cannot append ${type}`)
    this._assertEventFence(type, data)
    // log.append() runs the installed write guard (fence + lock assertion)
    // before writing; a rejection leaves both the file and this._apply untouched.
    if (this.log) this.log.append(type, data)
    else this._touchWriter() // in-memory runtime: still honour dataDir locking when given
    this._apply(type, data)
  }

  // ---------------------------------------------------------- locking/fencing

  /** Directory holding the runtime single-writer lock for this log/dataDir. */
  _lockLocation() {
    if (this._lockDirOption) return path.resolve(this._lockDirOption)
    if (this.log?.filePath) return path.join(path.dirname(this.log.filePath), '.locks')
    if (this._dataDir) return path.join(path.resolve(this._dataDir), '.locks')
    return null
  }

  /**
   * Assert/refresh the single-writer lock before a durable write.
   * - first durable write lazily acquires the lock (so opening a runtime for
   *   read-only replay never blocks another writer);
   * - a handle superseded by same-pid takeover or whose lock directory vanished
   *   throws INSTANCE_LOCK_LOST (never silently re-acquires a stolen lock);
   * - a lock held by another pid throws INSTANCE_LOCKED with the owner info.
   */
  _touchWriter() {
    if (this._closed) throw failure('RUNTIME_CLOSED', 'runtime has been closed; reopen a new MissionRuntime to write again')
    if (this.readOnly) throw failure(READ_ONLY_CODE, 'runtime is read-only')
    if (!this.lockEnabled) return
    if (!this._lock) {
      const lockDir = this._lockLocation()
      if (!lockDir) return // purely in-memory runtime: nothing durable to guard
      this._lock = acquireInstanceLock({
        lockDir, name: this._lockName, staleMs: this._lockStaleMs, samePidTakeover: this._samePidTakeover,
      })
      this._lastHeartbeatAt = Date.now()
      return
    }
    this._lock.assertHeld()
    const now = Date.now()
    const interval = Math.min(10_000, Math.max(500, Math.floor(this._lockStaleMs / 3)))
    if (now - this._lastHeartbeatAt >= interval) {
      if (!this._lock.heartbeat()) this._lock.assertHeld()
      this._lastHeartbeatAt = now
    }
  }

  /** Log write guard: fence first (cheap, no lock needed), then lock ownership. */
  _beforeLogWrite(type, data) {
    if (this.readOnly) throw failure(READ_ONLY_CODE, `runtime is read-only; cannot append ${type}`)
    this._assertEventFence(type, data)
    this._touchWriter()
  }

  /**
   * Validate an attempt's fencing token: the epoch issued when the attempt was
   * claimed. Rejects (FENCING_REJECTED) when:
   * - the epoch is missing (unless epochOptional),
   * - the supplied epoch differs from the attempt's own epoch (epoch-mismatch),
   * - the task has since issued a newer epoch (stale-attempt).
   * @param {any} attempt
   * @param {any} task
   * @param {unknown} suppliedEpoch
   * @param {string} op
   * @param {{epochOptional?: boolean}} [opts]
   */
  _assertAttemptFence(attempt, task, suppliedEpoch, op, opts = {}) {
    const latestEpoch = task ? task.attemptCount : attempt.epoch
    const missing = suppliedEpoch === undefined || suppliedEpoch === null
    if (missing && !opts.epochOptional) {
      throw fencingError(`${op} rejected: fencing epoch is required for attempt ${attempt.id}`, {
        attemptId: attempt.id, taskId: attempt.taskId, missionId: attempt.missionId,
        currentEpoch: attempt.epoch, latestEpoch, reason: 'missing-epoch', operation: op,
      })
    }
    if (!missing) {
      const epoch = Number(suppliedEpoch)
      if (!Number.isFinite(epoch) || epoch !== attempt.epoch) {
        throw fencingError(`${op} rejected: stale or mismatched epoch ${String(suppliedEpoch)}; attempt ${attempt.id} epoch is ${attempt.epoch}`, {
          attemptId: attempt.id, taskId: attempt.taskId, missionId: attempt.missionId,
          suppliedEpoch: Number.isFinite(epoch) ? epoch : String(suppliedEpoch),
          currentEpoch: attempt.epoch, latestEpoch, reason: 'epoch-mismatch', operation: op,
        })
      }
    }
    if (task && attempt.epoch < task.attemptCount) {
      throw fencingError(`${op} rejected: attempt ${attempt.id} at epoch ${attempt.epoch} is stale; task ${task.id} has advanced to epoch ${task.attemptCount}`, {
        attemptId: attempt.id, taskId: attempt.taskId, missionId: attempt.missionId,
        suppliedEpoch: missing ? undefined : Number(suppliedEpoch), currentEpoch: attempt.epoch, latestEpoch,
        reason: 'stale-attempt', operation: op,
      })
    }
    return attempt
  }

  /**
   * Append-time fence for attempt-scoped events. Runs for events emitted via
   * _append and for direct log.append calls (EffectLedger shares the log), so a
   * stale worker or stale handle cannot pollute the JSONL log even by bypassing
   * the runtime methods. Replay (_apply) never calls this: legacy logs whose
   * events predate the `epoch` field still replay unchanged.
   */
  _assertEventFence(type, data) {
    if (!FENCED_EVENT_TYPES.has(type)) return
    if (!data || typeof data !== 'object') {
      throw fencingError(`${type} rejected: event data is missing`, { reason: 'malformed-event', operation: type })
    }
    if (type === 'attempt.started') {
      const task = this._getTask(data.missionId, data.taskId)
      if (!task) throw fencingError(`attempt.started rejected: unknown task ${data.taskId}`, { reason: 'unknown-task', attemptId: data.attemptId, operation: type })
      const expected = task.attemptCount + 1
      if (!Number.isFinite(Number(data.epoch)) || Number(data.epoch) !== expected) {
        throw fencingError(`attempt.started rejected: epoch ${String(data.epoch)} is not the next epoch ${expected} for task ${data.taskId}`, {
          attemptId: data.attemptId, taskId: data.taskId, missionId: data.missionId,
          suppliedEpoch: Number.isFinite(Number(data.epoch)) ? Number(data.epoch) : String(data.epoch),
          currentEpoch: undefined, latestEpoch: task.attemptCount, reason: 'stale-attempt', operation: type,
        })
      }
      return
    }
    const attempt = this.attempts.get(data.attemptId)
    if (!attempt) {
      throw fencingError(`${type} rejected: unknown attempt ${String(data.attemptId)}`, { reason: 'unknown-attempt', attemptId: data.attemptId, operation: type })
    }
    if (data.taskId !== undefined && data.taskId !== attempt.taskId) {
      throw fencingError(`${type} rejected: task ${data.taskId} does not own attempt ${attempt.id}`, {
        attemptId: attempt.id, taskId: data.taskId, missionId: attempt.missionId, reason: 'task-mismatch', operation: type,
      })
    }
    if (data.missionId !== undefined && data.missionId !== attempt.missionId) {
      throw fencingError(`${type} rejected: mission ${data.missionId} does not own attempt ${attempt.id}`, {
        attemptId: attempt.id, taskId: attempt.taskId, missionId: data.missionId, reason: 'mission-mismatch', operation: type,
      })
    }
    const task = this._getTask(attempt.missionId, attempt.taskId)
    this._assertAttemptFence(attempt, task, data.epoch, type)
  }

  /** Release the single-writer lock held by this runtime (idempotent). */
  close() {
    this._closed = true
    if (!this._lock) return false
    let released = false
    try { released = this._lock.release() } catch { released = false }
    this._lock = null
    return released
  }

  [Symbol.dispose]() { this.close() }

  _bump(missionId, at) {
    const mission = this.missions.get(missionId)
    if (!mission) return
    mission.revision++
    mission.updatedAt = at ?? this.clock()
  }

  _apply(type, data) {
    switch (type) {
      case 'mission.created': {
        if (this.missions.has(data.missionId)) return
        this.missions.set(data.missionId, {
          id: data.missionId, goal: data.goal, status: 'draft', revision: 1,
          createdAt: data.at, updatedAt: data.at, createdBy: data.createdBy ?? null,
          planVersion: 0, taskIds: [], startedAt: null, completedAt: null,
          failedAt: null, cancelledAt: null, blockedReason: null, blockedDetails: null, failureReason: null, cancelReason: null,
        })
        return
      }
      case 'mission.armed': {
        const m = this.missions.get(data.missionId); if (!m) return
        m.status = 'ready'; this._bump(data.missionId, data.at); return
      }
      case 'mission.started': {
        const m = this.missions.get(data.missionId); if (!m) return
        m.status = 'running'; m.startedAt = data.at; this._bump(data.missionId, data.at); return
      }
      case 'mission.paused': {
        const m = this.missions.get(data.missionId); if (!m) return
        m.status = 'paused'; this._bump(data.missionId, data.at); return
      }
      case 'mission.resumed': {
        const m = this.missions.get(data.missionId); if (!m) return
        m.status = 'running'; m.blockedReason = null; m.blockedDetails = null; this._bump(data.missionId, data.at); return
      }
      case 'mission.blocked': {
        const m = this.missions.get(data.missionId); if (!m) return
        m.status = 'blocked'; m.blockedReason = data.reason ?? 'unknown'; m.blockedDetails = data.details ?? null; this._bump(data.missionId, data.at); return
      }
      case 'mission.verifying': {
        const m = this.missions.get(data.missionId); if (!m) return
        m.status = 'verifying'; this._bump(data.missionId, data.at); return
      }
      case 'mission.completed': {
        const m = this.missions.get(data.missionId); if (!m) return
        m.status = 'completed'; m.completedAt = data.at; this._bump(data.missionId, data.at); return
      }
      case 'mission.failed': {
        const m = this.missions.get(data.missionId); if (!m) return
        m.status = 'failed'; m.failedAt = data.at; m.failureReason = data.reason ?? 'failed'; this._bump(data.missionId, data.at); return
      }
      case 'mission.cancelled': {
        const m = this.missions.get(data.missionId); if (!m) return
        m.status = 'cancelled'; m.cancelledAt = data.at; m.cancelReason = data.reason ?? 'cancelled'; this._bump(data.missionId, data.at)
        for (const taskId of m.taskIds) {
          const t = this._getTask(m.id, taskId)
          if (t && !['done', 'failed', 'cancelled'].includes(t.status)) {
            t.status = 'cancelled'; t.ownerAttempt = null; t.updatedAt = data.at
          }
        }
        for (const a of this.attempts.values()) {
          if (a.missionId === m.id && ACTIVE_ATTEMPT.has(a.status)) { a.status = 'cancelled'; a.endedAt = data.at; a.exitReason = data.reason ?? 'mission-cancelled' }
        }
        return
      }
      case 'plan.accepted': {
        const m = this.missions.get(data.missionId); if (!m) return
        m.planVersion = data.planVersion; this._bump(data.missionId, data.at)
        for (const spec of data.tasks ?? []) {
          const key = this._taskKey(m.id, spec.id)
          if (this.tasks.has(key)) continue
          this.tasks.set(key, {
            missionId: m.id, id: spec.id, goal: spec.goal, deps: [...(spec.deps ?? [])],
            maxAttempts: spec.maxAttempts ?? 3, status: 'pending', attemptCount: 0,
            ownerAttempt: null, latestEvaluationId: null, createdAt: data.at, updatedAt: data.at,
          })
          m.taskIds.push(spec.id)
        }
        return
      }
      case 'task.ready': {
        const t = this._getTask(data.missionId, data.taskId); if (!t) return
        if (t.status === 'pending') { t.status = 'ready'; t.updatedAt = data.at }
        this._bump(data.missionId, data.at); return
      }
      case 'task.verifying': {
        const t = this._getTask(data.missionId, data.taskId); if (!t) return
        if (t.status === 'submitted' || t.status === 'verifying') { t.status = 'verifying'; t.updatedAt = data.at }
        this._bump(data.missionId, data.at); return
      }
      case 'attempt.started': {
        const m = this.missions.get(data.missionId); const t = this._getTask(data.missionId, data.taskId)
        if (!m || !t) return
        t.status = 'running'; t.ownerAttempt = data.attemptId; t.attemptCount++; t.updatedAt = data.at
        this.attempts.set(data.attemptId, {
          id: data.attemptId, missionId: data.missionId, taskId: data.taskId,
          workerId: data.workerId, sessionId: data.sessionId ?? null, epoch: data.epoch,
          status: 'active', startedAt: data.at, leaseExpiresAt: data.leaseExpiresAt,
          endedAt: null, exitReason: null, output: null, checkpoint: null, handoff: null,
          submittedAt: null, settledAt: null,
        })
        this._bump(data.missionId, data.at); return
      }
      case 'attempt.heartbeat': {
        const a = this.attempts.get(data.attemptId); if (!a) return
        a.leaseExpiresAt = data.leaseExpiresAt; this._bump(data.missionId, data.at); return
      }
      case 'attempt.session_bound': {
        const a = this.attempts.get(data.attemptId); if (!a) return
        a.sessionId = data.sessionId == null ? null : String(data.sessionId)
        this._bump(data.missionId, data.at); return
      }
      case 'attempt.submitted': {
        const a = this.attempts.get(data.attemptId); if (!a || a.status !== 'active') return
        a.status = 'submitted'; a.submittedAt = data.at; a.output = data.output ?? null; a.checkpoint = data.checkpoint ?? null; a.handoff = data.handoff ?? null
        const t = this._getTask(a.missionId, a.taskId)
        if (t && t.ownerAttempt === a.id && t.status === 'running') { t.status = 'submitted'; t.updatedAt = data.at }
        this._bump(a.missionId, data.at); return
      }
      case 'evaluation.recorded': {
        const m = this.missions.get(data.missionId); if (!m) return
        this.evaluations.set(data.evaluationId, { ...data })
        const a = this.attempts.get(data.attemptId); const t = this._getTask(data.missionId, data.taskId)
        if (a) {
          a.endedAt = data.at; a.settledAt = data.at
          a.status = data.verdict === 'pass' ? 'settled' : 'failed'
          a.exitReason = data.verdict === 'pass' ? 'completed' : 'verification-failed'
        }
        if (t) {
          t.latestEvaluationId = data.evaluationId; t.ownerAttempt = null; t.updatedAt = data.at
          if (data.verdict === 'pass') t.status = 'done'
          else if (t.attemptCount < t.maxAttempts) t.status = 'ready'
          else t.status = 'failed'
        }
        this._bump(data.missionId, data.at); return
      }
      case 'attempt.orphaned': {
        const a = this.attempts.get(data.attemptId); if (!a || a.status !== 'active') return
        a.status = 'orphaned'; a.endedAt = data.at; a.exitReason = 'lease-expired'
        const t = this._getTask(a.missionId, a.taskId)
        if (t && t.ownerAttempt === a.id) {
          t.ownerAttempt = null; t.updatedAt = data.at
          t.status = t.attemptCount >= t.maxAttempts ? 'failed' : 'ready'
        }
        this._bump(a.missionId, data.at); return
      }
      case 'attempt.failed': {
        const a = this.attempts.get(data.attemptId); if (!a || a.status !== 'active') return
        a.status = 'failed'; a.endedAt = data.at; a.exitReason = data.reason ?? 'failed'; a.retryable = data.retryable === true
        const t = this._getTask(a.missionId, a.taskId)
        if (t && t.ownerAttempt === a.id) {
          t.ownerAttempt = null; t.updatedAt = data.at
          t.status = data.retryable === true && t.attemptCount < t.maxAttempts ? 'ready' : 'failed'
        }
        this._bump(a.missionId, data.at); return
      }
      case 'attempt.cancelled': {
        const a = this.attempts.get(data.attemptId); if (!a) return
        if (ACTIVE_ATTEMPT.has(a.status)) { a.status = 'cancelled'; a.endedAt = data.at; a.exitReason = data.reason ?? 'cancelled' }
        this._bump(a.missionId, data.at); return
      }
      default:
    }
  }

  _requireMission(missionId) {
    const m = this.missions.get(missionId)
    if (!m) throw failure('MISSION_NOT_FOUND', `mission not found: ${missionId}`)
    return m
  }

  _checkRevision(mission, expectedRevision) {
    if (expectedRevision === undefined || expectedRevision === null) throw failure('REVISION_REQUIRED', 'expectedRevision is required')
    if (mission.revision !== expectedRevision) throw failure('REVISION_MISMATCH', `expected revision ${expectedRevision}, current ${mission.revision}`)
  }

  _allTasksDone(missionId) {
    const m = this.missions.get(missionId)
    return Boolean(m && m.taskIds.length > 0 && m.taskIds.every((id) => this._getTask(missionId, id)?.status === 'done'))
  }

  _refreshReadyTasks(missionId) {
    const m = this.missions.get(missionId)
    if (!m || m.status !== 'running') return
    for (const taskId of m.taskIds) {
      const t = this._getTask(missionId, taskId)
      if (!t || t.status !== 'pending') continue
      if (t.deps.every((dep) => this._getTask(missionId, dep)?.status === 'done')) {
        this._append('task.ready', { missionId, taskId, at: this.clock() })
      }
    }
  }

  // ---------------------------------------------------------------- missions

  createMission({ id, goal, createdBy = null, limits, at = this.clock() } = {}) {
    if (!id || !goal) throw failure('INVALID_MISSION', 'id and goal are required')
    if (this.missions.has(id)) throw failure('MISSION_EXISTS', `mission already exists: ${id}`)
    this._append('mission.created', { missionId: id, goal: String(goal), createdBy, at })
    if (this.budgetCoordinator) this.budgetCoordinator.createMission(id, limits !== undefined ? { limits } : {})
    return this.getMission(id)
  }

  acceptPlan(missionId, { tasks, planVersion, expectedRevision, at = this.clock() } = {}) {
    const m = this._requireMission(missionId)
    if (!['draft', 'ready', 'running'].includes(m.status)) throw failure('INVALID_STATE', `cannot accept plan in status ${m.status}`)
    if (expectedRevision !== undefined) this._checkRevision(m, expectedRevision)
    if (!Array.isArray(tasks) || tasks.length === 0) throw failure('INVALID_PLAN', 'tasks must be a non-empty array')
    const ids = new Set()
    for (const t of tasks) {
      if (!t?.id || !t?.goal) throw failure('INVALID_PLAN', 'each task needs id and goal')
      if (ids.has(t.id)) throw failure('INVALID_PLAN', `duplicate task id: ${t.id}`)
      ids.add(t.id)
    }
    for (const t of tasks) for (const dep of t.deps ?? []) {
      if (dep === t.id || !ids.has(dep)) throw failure('INVALID_PLAN', `unknown or self dependency ${dep} in task ${t.id}`)
    }
    const visiting = new Set(); const visited = new Set()
    const byId = new Map(tasks.map((t) => [t.id, t]))
    const visit = (id) => {
      if (visiting.has(id)) throw failure('INVALID_PLAN', 'dependency cycle detected')
      if (visited.has(id)) return
      visiting.add(id)
      for (const dep of byId.get(id).deps ?? []) visit(dep)
      visiting.delete(id); visited.add(id)
    }
    for (const t of tasks) visit(t.id)
    const version = planVersion ?? (m.planVersion + 1)
    this._append('plan.accepted', {
      missionId, planVersion: version, at,
      tasks: tasks.map((t) => ({ id: t.id, goal: String(t.goal), deps: [...(t.deps ?? [])], maxAttempts: t.maxAttempts ?? 3 })),
    })
    this._refreshReadyTasks(missionId)
    return this.getState(missionId)
  }

  armMission(missionId, { expectedRevision, at = this.clock() } = {}) {
    const m = this._requireMission(missionId); this._checkRevision(m, expectedRevision)
    if (m.status !== 'draft') throw failure('INVALID_STATE', `only draft can be armed, got ${m.status}`)
    this._append('mission.armed', { missionId, at }); return this.getMission(missionId)
  }

  startMission(missionId, { expectedRevision, at = this.clock() } = {}) {
    const m = this._requireMission(missionId); this._checkRevision(m, expectedRevision)
    if (m.status !== 'ready') throw failure('INVALID_STATE', `only ready can be started, got ${m.status}`)
    this._append('mission.started', { missionId, at })
    this._refreshReadyTasks(missionId)
    return this.getMission(missionId)
  }

  pauseMission(missionId, { expectedRevision, at = this.clock() } = {}) {
    const m = this._requireMission(missionId); this._checkRevision(m, expectedRevision)
    if (m.status !== 'running') throw failure('INVALID_STATE', `only running can be paused, got ${m.status}`)
    this._append('mission.paused', { missionId, at }); return this.getMission(missionId)
  }

  resumeMission(missionId, { expectedRevision, at = this.clock() } = {}) {
    const m = this._requireMission(missionId); this._checkRevision(m, expectedRevision)
    if (!['paused', 'blocked'].includes(m.status)) throw failure('INVALID_STATE', `only paused/blocked can be resumed, got ${m.status}`)
    this._append('mission.resumed', { missionId, at }); this._refreshReadyTasks(missionId); return this.getMission(missionId)
  }

  blockMission(missionId, { reason = 'blocked', expectedRevision, at = this.clock() } = {}) {
    const m = this._requireMission(missionId); this._checkRevision(m, expectedRevision)
    if (!['running', 'paused', 'verifying'].includes(m.status)) throw failure('INVALID_STATE', `cannot block in status ${m.status}`)
    this._append('mission.blocked', { missionId, reason, at }); return this.getMission(missionId)
  }

  /**
   * Internal/system budget guard: block a non-terminal mission without a
   * caller-supplied CAS revision (used when a guarded LLM reservation is
   * denied by the ledger). No-op for terminal or already-blocked missions.
   */
  blockMissionForBudget(missionId, { reason = 'budget-exhausted', details = null, at = this.clock() } = {}) {
    const m = this.missions.get(missionId)
    if (!m) return null
    if (!['running', 'paused', 'verifying'].includes(m.status)) return this.getMission(missionId)
    this._append('mission.blocked', { missionId, reason, details, actor: 'budget-guard', at })
    return this.getMission(missionId)
  }

  cancelMission(missionId, { reason = 'cancelled', expectedRevision, at = this.clock() } = {}) {
    const m = this._requireMission(missionId); this._checkRevision(m, expectedRevision)
    if (TERMINAL_MISSION.has(m.status)) throw failure('INVALID_STATE', `mission already terminal: ${m.status}`)
    for (const a of [...this.attempts.values()]) {
      if (a.missionId === missionId && ACTIVE_ATTEMPT.has(a.status)) this._append('attempt.cancelled', { attemptId: a.id, missionId, taskId: a.taskId, epoch: a.epoch, reason, at })
    }
    this._append('mission.cancelled', { missionId, reason, at }); return this.getMission(missionId)
  }

  // ------------------------------------------------------------------- tasks

  claimTask(taskId, { workerId, sessionId = null, ttlMs, at = this.clock(), missionId } = {}) {
    if (!workerId) throw failure('INVALID_WORKER', 'workerId is required')
    const task = missionId ? this._getTask(missionId, taskId) : [...this.tasks.values()].find((t) => t.id === taskId)
    if (!task) throw failure('TASK_NOT_FOUND', `task not found: ${taskId}`)
    const m = this._requireMission(task.missionId)
    if (m.status !== 'running') throw failure('MISSION_NOT_RUNNING', `mission is ${m.status}`)
    if (task.status !== 'ready') throw failure('TASK_NOT_READY', `task ${taskId} is ${task.status}`)
    if (sessionId && this.budgetCoordinator) this.budgetCoordinator.bindSession(m.id, String(sessionId), { role: 'execution' })
    const attemptId = newId('att'); const epoch = task.attemptCount + 1
    const leaseExpiresAt = at + (ttlMs ?? this.leaseTtlMs)
    this._append('attempt.started', { attemptId, missionId: m.id, taskId, workerId: String(workerId), sessionId: sessionId ? String(sessionId) : null, epoch, leaseExpiresAt, at })
    return this.getAttempt(attemptId)
  }

  heartbeat(attemptId, { epoch, extendMs, at = this.clock() } = {}) {
    const a = this.attempts.get(attemptId); if (!a) throw failure('ATTEMPT_NOT_FOUND', `attempt not found: ${attemptId}`)
    this._assertAttemptFence(a, this._getTask(a.missionId, a.taskId), epoch, 'heartbeat')
    if (a.status !== 'active') throw failure('ATTEMPT_NOT_ACTIVE', `attempt is ${a.status}`)
    const leaseExpiresAt = Math.max(a.leaseExpiresAt ?? 0, at + (extendMs ?? this.leaseTtlMs))
    this._append('attempt.heartbeat', { attemptId, missionId: a.missionId, taskId: a.taskId, epoch: a.epoch, leaseExpiresAt, at })
    return this.getAttempt(attemptId)
  }

  /**
   * Bind a live worker session (e.g. a DSH subagent childId) to an active
   * attempt. Used by automatic tool→EffectLedger interception to resolve the
   * owning mission/task/attempt from the DSH session id.
   * `epoch` is optional for compatibility with adapters that only hold the
   * attempt id, but a stale attempt (task advanced to a newer epoch) is always
   * rejected with FENCING_REJECTED; when supplied it must match.
   */
  bindAttemptSession(attemptId, sessionId, { epoch, at = this.clock() } = {}) {
    const a = this.attempts.get(attemptId); if (!a) throw failure('ATTEMPT_NOT_FOUND', `attempt not found: ${attemptId}`)
    this._assertAttemptFence(a, this._getTask(a.missionId, a.taskId), epoch, 'bindAttemptSession', { epochOptional: true })
    if (a.status !== 'active') throw failure('ATTEMPT_NOT_ACTIVE', `attempt is ${a.status}`)
    if (!sessionId) throw failure('INVALID_SESSION', 'sessionId is required')
    if (String(a.sessionId ?? '') === String(sessionId)) return this.getAttempt(attemptId)
    this._append('attempt.session_bound', { attemptId, missionId: a.missionId, taskId: a.taskId, epoch: a.epoch, sessionId: String(sessionId), at })
    return this.getAttempt(attemptId)
  }

  /** Return the active attempt bound to a session id, or null. */
  findActiveAttemptBySession(sessionId) {
    if (sessionId === undefined || sessionId === null) return null
    const sid = String(sessionId)
    for (const a of this.attempts.values()) {
      if (a.status === 'active' && String(a.sessionId ?? '') === sid) return structuredClone(a)
    }
    return null
  }

  /** Bind a session to a mission role account (execution/evaluation) when a budget coordinator is attached. */
  bindRoleSession(missionId, sessionId, role = 'evaluation') {
    if (!this.budgetCoordinator || !sessionId) return null
    return this.budgetCoordinator.bindSession(String(missionId), String(sessionId), { role })
  }

  submitAttempt(attemptId, { epoch, output = null, checkpoint = null, handoff = null, at = this.clock() } = {}) {
    const a = this.attempts.get(attemptId); if (!a) throw failure('ATTEMPT_NOT_FOUND', `attempt not found: ${attemptId}`)
    this._assertAttemptFence(a, this._getTask(a.missionId, a.taskId), epoch, 'submitAttempt')
    if (a.status !== 'active') throw failure('ATTEMPT_NOT_ACTIVE', `attempt is ${a.status}`)
    const m = this._requireMission(a.missionId)
    if (m.status !== 'running') throw failure('MISSION_NOT_RUNNING', `mission is ${m.status}`)
    this._verifyCheckpoint(checkpoint)
    this._append('attempt.submitted', { attemptId, missionId: a.missionId, taskId: a.taskId, epoch: a.epoch, output, checkpoint, handoff, at })
    return this.getAttempt(attemptId)
  }

  /** Validate checkpoint shape and, when an ArtifactStore is configured, verify artifact refs. */
  _verifyCheckpoint(checkpoint) {
    if (checkpoint === null || checkpoint === undefined) return
    if (typeof checkpoint !== 'object' || Array.isArray(checkpoint)) throw failure('CHECKPOINT_CORRUPT', 'checkpoint must be an object')
    if (checkpoint.sessionSeq !== undefined && (!Number.isInteger(checkpoint.sessionSeq) || checkpoint.sessionSeq < 0)) {
      throw failure('CHECKPOINT_CORRUPT', 'checkpoint.sessionSeq must be a non-negative integer')
    }
    if (this.artifacts && Array.isArray(checkpoint.artifactRefs)) {
      for (const ref of checkpoint.artifactRefs) {
        if (!this.artifacts.verify(ref)) throw failure('CHECKPOINT_CORRUPT', `checkpoint artifact missing or hash mismatch: ${ref}`)
      }
    }
    if (this.workspaceVerifier && checkpoint.workspaceCommit !== undefined && checkpoint.workspaceCommit !== null) {
      if (typeof checkpoint.workspaceCommit !== 'string' || checkpoint.workspaceCommit.length === 0 || this.workspaceVerifier(checkpoint.workspaceCommit) !== true) {
        throw failure('CHECKPOINT_CORRUPT', `checkpoint.workspaceCommit cannot be resolved: ${checkpoint.workspaceCommit}`)
      }
    }
  }

  /**
   * Mark an active worker attempt failed (e.g. worker threw). Retryable errors
   * return the task to ready within maxAttempts; otherwise task/mission fail.
   */
  failAttempt(attemptId, { epoch, reason = 'failed', retryable = false, at = this.clock() } = {}) {
    const a = this.attempts.get(attemptId); if (!a) throw failure('ATTEMPT_NOT_FOUND', `attempt not found: ${attemptId}`)
    this._assertAttemptFence(a, this._getTask(a.missionId, a.taskId), epoch, 'failAttempt')
    if (a.status !== 'active') throw failure('ATTEMPT_NOT_ACTIVE', `attempt is ${a.status}`)
    this._append('attempt.failed', { attemptId, missionId: a.missionId, taskId: a.taskId, epoch: a.epoch, reason, retryable: retryable === true, at })
    const task = this._getTask(a.missionId, a.taskId)
    const mission = this.missions.get(a.missionId)
    if (task?.status === 'failed' && mission?.status === 'running') {
      this._append('mission.failed', { missionId: a.missionId, reason: `task ${task.id} failed after ${task.attemptCount} attempts: ${reason}`, at })
    }
    return { attempt: this.getAttempt(attemptId), task: task ? structuredClone(task) : null, mission: this.getMission(a.missionId) }
  }

  recordEvaluation(taskId, { attemptId, epoch, evaluatorId = 'evaluator', verdict, evidence = [], reason = '', at = this.clock(), missionId, evaluatorSessionId = null } = {}) {
    const task = missionId ? this._getTask(missionId, taskId) : [...this.tasks.values()].find((t) => t.id === taskId)
    if (!task) throw failure('TASK_NOT_FOUND', `task not found: ${taskId}`)
    const m = this._requireMission(task.missionId)
    const attempt = this.attempts.get(attemptId)
    if (!attempt || attempt.taskId !== taskId || attempt.missionId !== task.missionId) throw failure('ATTEMPT_NOT_FOUND', 'attempt does not belong to task')
    // Fence before any state check: a stale evaluator/worker token is rejected
    // as FENCING_REJECTED even if the mission/task have moved on.
    this._assertAttemptFence(attempt, task, epoch, 'recordEvaluation')
    if (m.status !== 'running' || task.status !== 'submitted') throw failure('INVALID_STATE', `evaluation requires running mission and submitted task (mission=${m.status}, task=${task.status})`)
    if (attempt.status !== 'submitted') throw failure('ATTEMPT_NOT_SUBMITTED', `attempt is ${attempt.status}`)
    if (!['pass', 'fail'].includes(verdict)) throw failure('INVALID_VERDICT', 'verdict must be pass or fail')
    if (verdict === 'pass' && (!Array.isArray(evidence) || evidence.length === 0 || evidence.some((e) => !e || typeof e.hash !== 'string' || e.hash.length === 0))) {
      throw failure('EVIDENCE_REQUIRED', 'passing evaluation requires at least one evidence item with a hash')
    }
    if (verdict === 'pass' && this.artifacts) {
      for (const e of evidence) {
        if (!this.artifacts.verify(e.hash)) throw failure('EVIDENCE_NOT_FOUND', `evidence artifact missing or hash mismatch: ${e.hash}`)
      }
    }
    if (evaluatorSessionId && this.budgetCoordinator) this.bindRoleSession(m.id, evaluatorSessionId, 'evaluation')
    this._append('task.verifying', { missionId: m.id, taskId, attemptId: attempt.id, epoch: attempt.epoch, at })
    const evaluationId = newId('eval')
    this._append('evaluation.recorded', { evaluationId, missionId: m.id, taskId, attemptId, epoch: attempt.epoch, evaluatorId: String(evaluatorId), verdict, evidence: [...evidence], reason, at })
    const updated = this._getTask(m.id, taskId)
    if (updated.status === 'done') {
      this._refreshReadyTasks(m.id)
      if (this._allTasksDone(m.id)) {
        this._append('mission.verifying', { missionId: m.id, at })
        this._append('mission.completed', { missionId: m.id, reason: 'all required tasks done and evaluations passed', at })
      }
    } else if (updated.status === 'failed') {
      this._append('mission.failed', { missionId: m.id, reason: `task ${taskId} failed after ${updated.attemptCount} attempts`, at })
    }
    return { ...this.evaluations.get(evaluationId) }
  }

  recoverOrphans({ now = this.clock(), missionId = null } = {}) {
    const expired = [...this.attempts.values()].filter((a) => a.status === 'active' && a.leaseExpiresAt <= now && (!missionId || a.missionId === missionId))
    const recovered = []
    const effectSummary = { unknown: [], retryable: [], committed: [] }
    for (const a of expired) {
      this._append('attempt.orphaned', { attemptId: a.id, missionId: a.missionId, taskId: a.taskId, epoch: a.epoch, reason: 'lease-expired', at: now })
      const effects = this.effects.handleOrphanedAttempt(a.id, { at: now })
      effectSummary.unknown.push(...effects.unknown); effectSummary.retryable.push(...effects.retryable); effectSummary.committed.push(...effects.committed)
      const t = this._getTask(a.missionId, a.taskId)
      if (t?.status === 'failed') {
        const m = this.missions.get(a.missionId)
        if (m && m.status === 'running') this._append('mission.failed', { missionId: a.missionId, reason: `task ${t.id} failed after ${t.attemptCount} attempts (orphaned)`, at: now })
      }
      recovered.push(a.id)
    }
    return { recovered: recovered.length, attemptIds: recovered, effects: effectSummary, at: now }
  }

  // ----------------------------------------------------------------- queries

  getMission(missionId) {
    const m = this.missions.get(missionId)
    if (!m) return null
    return structuredClone(m)
  }

  getAttempt(attemptId) {
    const a = this.attempts.get(attemptId)
    return a ? structuredClone(a) : null
  }

  listTasks(missionId) {
    const m = this.missions.get(missionId)
    if (!m) return []
    return m.taskIds.map((id) => structuredClone(this._getTask(missionId, id)))
  }

  listAttempts(missionId) {
    return [...this.attempts.values()].filter((a) => a.missionId === missionId).map((a) => structuredClone(a))
  }

  listEvaluations(missionId) {
    return [...this.evaluations.values()].filter((e) => e.missionId === missionId).map((e) => structuredClone(e))
  }

  /**
   * Build the structured handoff from the most recent Attempt of a task.
   * Returns null when no Attempt exists yet.
   */
  buildHandoffForTask(taskId, { missionId } = {}) {
    const task = missionId ? this._getTask(missionId, taskId) : [...this.tasks.values()].find((t) => t.id === taskId)
    if (!task) return null
    const mission = this.missions.get(task.missionId)
    const attempts = [...this.attempts.values()].filter((a) => a.missionId === task.missionId && a.taskId === taskId)
    if (attempts.length === 0) return null
    const attempt = attempts[attempts.length - 1]
    const evaluations = [...this.evaluations.values()].filter((e) => e.missionId === task.missionId && e.taskId === taskId)
    return buildHandoff({ mission: structuredClone(mission), task: structuredClone(task), attempt: structuredClone(attempt), evaluations: evaluations.map((e) => structuredClone(e)) })
  }

  getState(missionId) {
    const mission = this.getMission(missionId)
    if (!mission) return null
    return { mission, tasks: this.listTasks(missionId), attempts: this.listAttempts(missionId), evaluations: this.listEvaluations(missionId) }
  }

  listMissions() {
    return [...this.missions.values()].map((m) => structuredClone(m))
  }
}
