// SPDX-License-Identifier: MIT
// M3 worker isolation + serial integration queue (ADR-0033).
// WorktreeManager gives each attempt its own git worktree/branch; MergeQueue
// integrates branches into a target branch one at a time and surfaces conflicts
// for an explicit resolver (or aborts the merge cleanly when unresolved).

import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { MissionDriver } from './driver.js'

const safeName = (value) => String(value ?? '').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80) || 'x'
const git = (cwd, args, { allowFail = false } = {}) => {
  const r = spawnSync('git', ['-c', 'user.name=Cairnline', '-c', 'user.email=cairnline@local', ...args], { cwd, encoding: 'utf8', windowsHide: true, maxBuffer: 16 * 1024 * 1024 })
  if (r.status !== 0 && !allowFail) {
    const error = new Error(`git ${args.join(' ')} failed: ${(r.stderr || r.stdout || '').trim().slice(0, 500)}`)
    error.code = 'GIT_FAILED'; error.status = r.status; error.stdout = r.stdout; error.stderr = r.stderr
    throw error
  }
  return r
}

export class WorktreeManager {
  /** @param {{repoDir: string, worktreeDir?: string}} options */
  constructor(options = {}) {
    if (!options.repoDir) throw new TypeError('WorktreeManager requires repoDir')
    this.repoDir = path.resolve(options.repoDir)
    this.worktreeDir = path.resolve(options.worktreeDir ?? path.join(this.repoDir, '.cairnline', 'worktrees'))
  }

  isGitRepo() {
    return git(this.repoDir, ['rev-parse', '--is-inside-work-tree'], { allowFail: true }).status === 0
  }

  /**
   * Create an isolated worktree + branch for one task attempt.
   * @param {{taskId?: string, attemptId?: string, baseRef?: string, branch?: string}} spec
   */
  create(spec = {}) {
    if (!this.isGitRepo()) throw new Error(`not a git repository: ${this.repoDir}`)
    const taskId = String(spec.taskId ?? 'task'); const attemptId = String(spec.attemptId ?? taskId)
    const branch = spec.branch ? String(spec.branch) : `cairnline/wt-${safeName(attemptId)}`
    if (!/^[A-Za-z0-9._/-]+$/.test(branch) || branch.startsWith('-') || branch.includes('..')) throw new Error('invalid branch name')
    const baseRef = String(spec.baseRef ?? 'HEAD'); if (baseRef.startsWith('-') || /\s/.test(baseRef)) throw new Error('invalid baseRef')
    const baseCommit = git(this.repoDir, ['rev-parse', baseRef]).stdout.trim()
    fs.mkdirSync(this.worktreeDir, { recursive: true })
    const worktreePath = path.join(this.worktreeDir, safeName(attemptId))
    if (fs.existsSync(worktreePath)) throw new Error(`worktree path already exists: ${worktreePath}`)
    git(this.repoDir, ['worktree', 'add', '-b', branch, worktreePath, baseCommit])
    return { taskId, attemptId, branch, path: worktreePath, baseRef, baseCommit }
  }

  /** Stage all changes in a worktree and commit them if non-empty. */
  commitWorktree(worktreePath, message = 'cairnline worktree change') {
    git(worktreePath, ['add', '-A'])
    const diff = git(worktreePath, ['diff', '--cached', '--quiet'], { allowFail: true })
    if (diff.status === 0) return { changed: false, commit: null, branch: git(worktreePath, ['symbolic-ref', '--short', 'HEAD']).stdout.trim() }
    git(worktreePath, ['commit', '-m', String(message)])
    return { changed: true, commit: git(worktreePath, ['rev-parse', 'HEAD']).stdout.trim(), branch: git(worktreePath, ['symbolic-ref', '--short', 'HEAD']).stdout.trim() }
  }

  list() {
    const r = git(this.repoDir, ['worktree', 'list', '--porcelain'])
    const entries = []; let cur = {}
    for (const line of r.stdout.split('\n')) {
      if (!line.trim()) { if (cur.path) entries.push(cur); cur = {}; continue }
      if (line.startsWith('worktree ')) cur.path = line.slice(9)
      else if (line.startsWith('HEAD ')) cur.head = line.slice(5)
      else if (line.startsWith('branch ')) cur.branch = line.slice(7).replace(/^refs\/heads\//, '')
      else if (line === 'bare') cur.bare = true
    }
    if (cur.path) entries.push(cur)
    return entries
  }

  remove(worktreePath, { force = true } = {}) {
    // Safety: only ever remove paths strictly inside this manager's worktreeDir
    // (never the primary repo, its parent, or another checkout).
    const target = path.resolve(String(worktreePath ?? ''))
    const root = path.resolve(this.worktreeDir)
    const withSep = (p) => p.endsWith(path.sep) ? p : p + path.sep
    // Windows paths are case-insensitive and realpath may expand 8.3 short names
    // (RUNNER~1) or change drive/user case; compare real paths on both sides.
    const fold = (s) => process.platform === 'win32' ? s.toLowerCase() : s
    let rootReal = root, targetReal = target
    try { rootReal = fs.realpathSync.native(root) } catch { /* root may not exist yet */ }
    try { targetReal = fs.realpathSync.native(target) } catch { /* target may already be gone */ }
    const allowed = fold(targetReal).startsWith(fold(withSep(rootReal))) || fold(target).startsWith(fold(withSep(root)))
    if (!allowed) return false
    const r = git(this.repoDir, ['worktree', 'remove', ...(force ? ['--force'] : []), worktreePath], { allowFail: true })
    // Some git versions report success (or refuse a dirty worktree remove) yet
    // leave the directory behind on Linux; always ensure it is gone with --force.
    if (force && fs.existsSync(target)) { try { fs.rmSync(target, { recursive: true, force: true }) } catch { /* best-effort */ } }
    git(this.repoDir, ['worktree', 'prune'], { allowFail: true })
    return r.status === 0 || !fs.existsSync(worktreePath)
  }

  /**
   * Delete a best-of-N candidate branch after its losing worktree was removed.
   * Restricted to the cairnline/bon-* namespace so callers cannot delete
   * arbitrary repository branches through cleanup.
   */
  deleteBranch(branch, { force = true } = {}) {
    const b = String(branch ?? '')
    if (!/^cairnline\/bon-[A-Za-z0-9._/-]+$/.test(b) || b.includes('..')) return false
    const r = git(this.repoDir, ['branch', ...(force ? ['-D'] : ['-d']), b], { allowFail: true })
    return r.status === 0
  }

  /**
   * Remove stale worker worktrees under worktreeDir (never the primary
   * checkout or the MergeQueue integration worktree), optionally deleting
   * their cairnline/wt-* branches. Active attempt ids are always kept.
   */
  pruneStale({ activeIds = [], now = Date.now(), maxAgeMs = 0, deleteBranches = true } = {}) {
    const active = new Set(activeIds.map(String))
    let rootReal = path.resolve(this.worktreeDir)
    try { rootReal = fs.realpathSync.native(rootReal) } catch { /* directory may not exist yet */ }
    const rootPrefix = rootReal + path.sep
    const integrationPath = path.join(rootReal, 'integration')
    const removed = []; const kept = []
    const entries = this.list().map((w) => {
      let resolved = path.resolve(w.path)
      try { resolved = fs.realpathSync.native(resolved) } catch { /* worktree may have vanished */ }
      return { ...w, path: resolved }
    }).filter((w) => w.path.startsWith(rootPrefix) && w.path !== integrationPath)
    for (const entry of entries) {
      const attemptId = path.basename(entry.path)
      if (active.has(attemptId)) { kept.push({ attemptId, reason: 'active' }); continue }
      let mtime = now
      try { mtime = fs.statSync(entry.path).mtimeMs } catch { /* vanished */ }
      if (now - mtime < maxAgeMs) { kept.push({ attemptId, reason: 'young' }); continue }
      const ok = this.remove(entry.path)
      if (!ok) { kept.push({ attemptId, reason: 'remove-failed' }); continue }
      if (deleteBranches && typeof entry.branch === 'string' && entry.branch.startsWith('cairnline/wt-')) git(this.repoDir, ['branch', '-D', entry.branch], { allowFail: true })
      removed.push({ attemptId, path: entry.path, branch: entry.branch ?? null })
    }
    return { removed, kept, checked: entries.length }
  }
}

export class MergeQueue {
  /**
   * @param {{repoDir: string, targetBranch?: string, baseRef?: string, worktreeDir: string, queueFile?: string, lockTimeoutMs?: number, lockStaleMs?: number}} options
   */
  constructor(options = {}) {
    if (!options.repoDir || !options.worktreeDir) throw new TypeError('MergeQueue requires repoDir and worktreeDir')
    this.repoDir = path.resolve(options.repoDir)
    this.worktreeDir = path.resolve(options.worktreeDir)
    this.targetBranch = options.targetBranch ?? 'main'
    this.baseRef = options.baseRef ?? 'HEAD'
    this.integrationPath = path.join(this.worktreeDir, 'integration')
    this.queue = []; this.integrated = []; this.history = []
    this.escalations = []
    this.conflictMissions = {}
    this.queueFile = options.queueFile ? path.resolve(options.queueFile) : null
    this.lockTimeoutMs = Number.isFinite(options.lockTimeoutMs) ? options.lockTimeoutMs : 3000
    this.lockStaleMs = Number.isFinite(options.lockStaleMs) ? options.lockStaleMs : 60000
    this.lockPath = this.queueFile ? `${this.queueFile}.lock` : null
    this.onEscalation = typeof options.onEscalation === 'function' ? options.onEscalation : null
    this.notifier = options.notifier ?? null
    this.onConflictMissionCompleted = typeof options.onConflictMissionCompleted === 'function' ? options.onConflictMissionCompleted : null
    if (this.queueFile && fs.existsSync(this.queueFile)) {
      try {
        const saved = JSON.parse(fs.readFileSync(this.queueFile, 'utf8'))
        if (Array.isArray(saved.queue)) this.queue = saved.queue
        if (Array.isArray(saved.integrated)) this.integrated = saved.integrated
        if (Array.isArray(saved.history)) this.history = saved.history
        if (Array.isArray(saved.escalations)) this.escalations = saved.escalations
        if (saved.conflictMissions && typeof saved.conflictMissions === 'object') this.conflictMissions = saved.conflictMissions
      } catch { /* corrupt queue file starts empty; integration branch remains authoritative */ }
    }
  }

  _save() {
    if (!this.queueFile) return
    fs.mkdirSync(path.dirname(this.queueFile), { recursive: true })
    const tmp = `${this.queueFile}.${process.pid}.${Date.now()}.tmp`
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, targetBranch: this.targetBranch, queue: this.queue, integrated: this.integrated, history: this.history, escalations: this.escalations, conflictMissions: this.conflictMissions }, null, 2) + '\n', 'utf8')
    fs.renameSync(tmp, this.queueFile)
  }

  _reload() {
    if (!this.queueFile || !fs.existsSync(this.queueFile)) return
    try {
      const saved = JSON.parse(fs.readFileSync(this.queueFile, 'utf8'))
      if (Array.isArray(saved.queue)) this.queue = saved.queue
      if (Array.isArray(saved.integrated)) this.integrated = saved.integrated
      if (Array.isArray(saved.history)) this.history = saved.history
      if (Array.isArray(saved.escalations)) this.escalations = saved.escalations
      if (saved.conflictMissions && typeof saved.conflictMissions === 'object') this.conflictMissions = saved.conflictMissions
    } catch { /* keep current state on corrupt file */ }
  }

  _staleLock() {
    if (!this.lockPath) return false
    try { return Date.now() - fs.statSync(this.lockPath).mtimeMs > this.lockStaleMs } catch { return false }
  }

  _tryLockSync() {
    if (!this.lockPath) return true
    fs.mkdirSync(path.dirname(this.lockPath), { recursive: true })
    try { fs.mkdirSync(this.lockPath); fs.writeFileSync(path.join(this.lockPath, 'owner'), `${process.pid}\n`, 'utf8'); return true } catch (error) {
      if (error.code !== 'EEXIST') throw error
      if (this._staleLock()) { try { fs.rmSync(this.lockPath, { recursive: true, force: true }) } catch {} ; try { fs.mkdirSync(this.lockPath); fs.writeFileSync(path.join(this.lockPath, 'owner'), `${process.pid}\n`, 'utf8'); return true } catch { return false } }
      return false
    }
  }

  _releaseLock() { if (this.lockPath) { try { fs.rmSync(this.lockPath, { recursive: true, force: true }) } catch {} } }

  _withSyncLock(fn) {
    if (!this.lockPath) return fn()
    const deadline = Date.now() + this.lockTimeoutMs
    while (!this._tryLockSync()) {
      if (Date.now() >= deadline) { const error = new Error('MergeQueue is locked by another writer'); error.code = 'QUEUE_LOCKED'; throw error }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15)
    }
    try { this._reload(); return fn() } finally { this._releaseLock() }
  }

  async _withAsyncLock(fn) {
    if (!this.lockPath) return fn()
    const deadline = Date.now() + this.lockTimeoutMs
    while (!this._tryLockSync()) {
      if (Date.now() >= deadline) { const error = new Error('MergeQueue is locked by another writer'); error.code = 'QUEUE_LOCKED'; throw error }
      await new Promise((r) => setTimeout(r, 15))
    }
    try { this._reload(); return await fn() } finally { this._releaseLock() }
  }

  _ensureIntegration() {
    if (fs.existsSync(path.join(this.integrationPath, '.git'))) return this.integrationPath
    fs.mkdirSync(this.worktreeDir, { recursive: true })
    const exists = git(this.repoDir, ['rev-parse', '--verify', `refs/heads/${this.targetBranch}`], { allowFail: true }).status === 0
    if (exists) git(this.repoDir, ['worktree', 'add', this.integrationPath, this.targetBranch])
    else git(this.repoDir, ['worktree', 'add', '-b', this.targetBranch, this.integrationPath, this.baseRef])
    return this.integrationPath
  }

  /** @param {{id?: string, ref: string, taskId?: string, attemptId?: string}} item */
  enqueue(item) {
    if (!item || typeof item.ref !== 'string' || !item.ref || item.ref.startsWith('-')) throw new TypeError('MergeQueue item requires a safe ref/branch/commit')
    return this._withSyncLock(() => {
      const entry = { ...item, id: String(item.id ?? item.ref), status: 'pending', enqueuedAt: Date.now() }
      const existing = this.queue.find((x) => x.id === entry.id) ?? this.integrated.find((x) => x.id === entry.id)
      if (existing) return existing
      this.queue.push(entry); this._save(); return entry
    })
  }

  status() {
    return { queue: this.queue.map((x) => ({ ...x })), integrated: this.integrated.map((x) => ({ ...x })), history: this.history.map((x) => ({ ...x })), escalations: this.escalations.map((x) => ({ ...x })), conflictMissions: Object.fromEntries(Object.entries(this.conflictMissions).map(([k, v]) => [k, { ...v }])), integrationPath: this.integrationPath, targetBranch: this.targetBranch }
  }

  escalationsList() { return this.escalations.map((x) => ({ ...x })) }

  resolveEscalation(itemId, options = {}) {
    // ADR-0054: public mutation is serialized with enqueue/processNext under
    // the queueFile lock and reloads latest state before writing.
    return this._withSyncLock(() => this._resolveEscalationUnlocked(itemId, options))
  }

  _resolveEscalationUnlocked(itemId, { resolvedBy = 'human', note = '', at = Date.now() } = {}) {
    const e = this.escalations.find((x) => x.itemId === String(itemId) && x.status === 'open')
    if (!e) return null
    e.status = 'resolved'; e.resolvedBy = String(resolvedBy); e.note = String(note); e.resolvedAt = at
    if (this.conflictMissions[String(itemId)]) {
      // Escalation resolution is advisory for the queue; it never claims the
      // MissionRuntime task completed (mission state remains authoritative).
      this.conflictMissions[String(itemId)].escalationResolved = true
      this.conflictMissions[String(itemId)].resolvedAt = at
      this.conflictMissions[String(itemId)].completionAuthority = 'mission-runtime'
    }
    this._save(); return { ...e }
  }

  _openEscalation(item, conflicts) {
    const existing = this.escalations.find((x) => x.itemId === item.id && x.status === 'open')
    if (existing) { existing.conflicts = [...conflicts]; return existing }
    const entry = { id: `esc:${item.id}`, itemId: item.id, ref: item.ref, taskId: item.taskId ?? null, attemptId: item.attemptId ?? null, conflicts: [...conflicts], status: 'open', createdAt: Date.now(), resolvedBy: null, note: '', resolvedAt: null }
    this.escalations.push(entry)
    if (this.onEscalation) { try { this.onEscalation({ ...entry }) } catch { /* notifier failures must not corrupt the queue */ } }
    if (this.notifier?.notify) { try { Promise.resolve(this.notifier.notify({ type: 'escalation.open', ...entry })).catch(() => {}) } catch { /* notifier failures must not corrupt the queue */ } }
    return entry
  }

  /** Build a bounded conflict-resolution task descriptor for an open escalation (ADR-0043). */
  conflictTaskFor(itemId) {
    const esc = this.escalations.find((x) => x.itemId === String(itemId) && x.status === 'open')
    if (!esc) return null
    return {
      id: `conflict-task:${esc.itemId}`, kind: 'conflict-resolution',
      goal: `Resolve merge conflict for ${esc.itemId} on ${esc.conflicts.join(', ')}`,
      conflicts: [...esc.conflicts], ref: esc.ref, taskId: esc.taskId ?? null, attemptId: esc.attemptId ?? null,
      maxAttempts: 2, allowedActions: ['read', 'edit', 'test'], escalationId: esc.id,
    }
  }

  /**
   * ADR-0044: materialize an open conflict escalation as a separate draft
   * MissionRuntime mission containing one bounded conflict-resolution task.
   * Idempotent per item id; does not arm/start it (a human/operator must
   * approve start). Returns null when no open escalation exists.
   * @param {{runtime: any, itemId: string, missionIdPrefix?: string, autoStart?: boolean}} options
   */
  dispatchConflictTask({ runtime, itemId, missionIdPrefix = 'conflict', autoStart = false } = {}) {
    if (!runtime || typeof runtime.createMission !== 'function' || typeof runtime.getMission !== 'function') throw new TypeError('dispatchConflictTask requires runtime')
    return this._withSyncLock(() => this._dispatchConflictTaskUnlocked({ runtime, itemId, missionIdPrefix, autoStart }))
  }

  _dispatchConflictTaskUnlocked({ runtime, itemId, missionIdPrefix = 'conflict', autoStart = false } = {}) {
    const descriptor = this.conflictTaskFor(itemId)
    if (!descriptor) return null
    const missionId = `${missionIdPrefix}-${String(itemId)}`
    if (runtime.getMission(missionId)) {
      this.conflictMissions[String(itemId)] = { ...(this.conflictMissions[String(itemId)] ?? {}), missionId, taskId: descriptor.id, escalationId: descriptor.escalationId, state: runtime.getMission(missionId).status === 'draft' ? 'draft' : 'running', completionAuthority: 'mission-runtime' }
      this._save()
      return { missionId, taskId: descriptor.id, descriptor, created: false, started: false }
    }
    runtime.createMission({ id: missionId, goal: descriptor.goal, createdBy: 'merge-queue' })
    runtime.acceptPlan(missionId, { tasks: [{ id: descriptor.id, goal: descriptor.goal, maxAttempts: descriptor.maxAttempts }] })
    let started = false
    if (autoStart === true) {
      // Explicit opt-in only: arm + start with the current CAS revision.
      const current = runtime.getMission(missionId)
      runtime.armMission(missionId, { expectedRevision: current.revision })
      runtime.startMission(missionId, { expectedRevision: runtime.getMission(missionId).revision })
      started = true
    }
    this.conflictMissions[String(itemId)] = { missionId, taskId: descriptor.id, escalationId: descriptor.escalationId, state: started ? 'running' : 'draft', escalationResolved: false, dispatchedAt: Date.now(), resolvedAt: null, completionAuthority: 'mission-runtime' }
    this._save()
    return { missionId, taskId: descriptor.id, descriptor, created: true, started }
  }

  conflictMissionFor(itemId) { const entry = this.conflictMissions[String(itemId)]; return entry ? { ...entry } : null }

  /**
   * ADR-0062: actually drive a dispatched conflict mission to completion via
   * MissionDriver (worker/evaluator), updating conflictMissions state from the
   * authoritative MissionRuntime status and notifying HITL listeners.
   */
  async driveConflictMission({ runtime, itemId, worker, evaluator, maxSteps = 200 } = {}) {
    if (!runtime || typeof runtime.getMission !== 'function') throw new TypeError('driveConflictMission requires runtime')
    if (!worker || typeof worker.run !== 'function') throw new TypeError('driveConflictMission requires worker.run')
    if (!evaluator || typeof evaluator.evaluate !== 'function') throw new TypeError('driveConflictMission requires evaluator.evaluate')
    const missionId = this._withSyncLock(() => {
      const entry = this.conflictMissions[String(itemId)]; if (!entry) return null
      const mission = runtime.getMission(entry.missionId); if (!mission) return null
      if (mission.status === 'draft') { runtime.armMission(entry.missionId, { expectedRevision: mission.revision }); runtime.startMission(entry.missionId, { expectedRevision: runtime.getMission(entry.missionId).revision }); entry.state = 'running'; this._save() }
      else if (mission.status === 'running') { entry.state = 'running'; this._save() }
      return entry.missionId
    })
    if (!missionId) return null
    const result = await new MissionDriver({ runtime }).runUntilIdle(missionId, { worker, evaluator, maxSteps })
    const finalMission = runtime.getMission(missionId)
    const conflictMission = this._withSyncLock(() => {
      const entry = this.conflictMissions[String(itemId)]; if (!entry) return null
      entry.state = finalMission.status; entry.missionUpdatedAt = Date.now(); entry.completionAuthority = 'mission-runtime'
      if (finalMission.status === 'completed') { entry.missionCompleted = true; entry.missionCompletedAt = Date.now() }
      this._save(); return { ...entry }
    })
    if (finalMission.status === 'completed' && conflictMission) {
      const event = { type: 'conflict_mission.completed', itemId: String(itemId), missionId, taskId: conflictMission.taskId ?? null, state: finalMission.status }
      if (this.notifier?.notify) { try { await this.notifier.notify(event) } catch { /* notification failure must not break mission completion */ } }
      if (this.onConflictMissionCompleted) { try { this.onConflictMissionCompleted(event) } catch { /* listener failure is isolated */ } }
    }
    return { missionId, status: finalMission.status, result, conflictMission }
  }

  /**
   * Try to merge the head of the queue into target. On conflict, calls
   * `resolve({ item, conflicts, worktreePath, repoDir, git })`; if it resolves
   * (returns anything other than false) the queue stages all changes and
   * completes the merge commit. Without a resolver (or when it returns false)
   * the merge is aborted cleanly and the item stays at the head of the queue.
   */
  async processNext({ resolve = null } = {}) {
    return this._withAsyncLock(() => this._processNextUnlocked({ resolve }))
  }

  async _processNextUnlocked({ resolve = null } = {}) {
    if (this.queue.length === 0) return null
    const item = this.queue[0]; const wt = this._ensureIntegration()
    const merge = git(wt, ['merge', '--no-ff', '--no-edit', item.ref], { allowFail: true })
    if (merge.status === 0) {
      const mergeCommit = git(wt, ['rev-parse', 'HEAD']).stdout.trim()
      const entry = { ...item, status: 'merged', mergeCommit, mergedAt: Date.now() }
      this.queue.shift(); this.integrated.push(entry)
      const result = { status: 'merged', id: item.id, mergeCommit, item: entry }
      this.history.push(result); this._save(); return result
    }
    const conflicts = git(wt, ['diff', '--name-only', '--diff-filter=U'], { allowFail: true }).stdout.split('\n').map((x) => x.trim()).filter(Boolean)
    if (conflicts.length === 0) {
      git(wt, ['merge', '--abort'], { allowFail: true })
      const result = { status: 'error', id: item.id, error: (merge.stderr || merge.stdout || 'merge failed').trim().slice(0, 500) }
      this.history.push(result); this._save(); return result
    }
    if (typeof resolve === 'function') {
      let ok = true
      try { ok = await resolve({ item: { ...item }, conflicts: [...conflicts], worktreePath: wt, repoDir: this.repoDir, git: (args, opts) => git(wt, args, opts) }) } catch { ok = false }
      if (ok !== false) {
        git(wt, ['add', '-A'])
        const commit = git(wt, ['commit', '-m', `cairnline: resolve conflicts for ${item.id}`], { allowFail: true })
        if (commit.status === 0) {
          const mergeCommit = git(wt, ['rev-parse', 'HEAD']).stdout.trim()
          const entry = { ...item, status: 'merged', mergeCommit, resolvedConflicts: conflicts, mergedAt: Date.now() }
          this.queue.shift(); this.integrated.push(entry)
          this._resolveEscalationUnlocked(item.id, { resolvedBy: 'resolver', note: 'conflicts resolved by resolver' })
          const result = { status: 'merged', id: item.id, mergeCommit, resolvedConflicts: conflicts, item: entry }
          this.history.push(result); this._save(); return result
        }
      }
    }
    git(wt, ['merge', '--abort'], { allowFail: true })
    const escalation = this._openEscalation(item, conflicts)
    const result = { status: 'conflict', id: item.id, conflicts, escalation: { ...escalation } }
    this.history.push(result); this._save(); return result
  }

  /** Drain in order. Stops at the first unresolved conflict/error; retry later. */
  async drain({ resolve = null, max = 100 } = {}) {
    const results = []
    for (let i = 0; i < max; i++) {
      const r = await this.processNext({ resolve })
      if (!r) break
      results.push(r)
      if (r.status !== 'merged') break
    }
    return { results, integratedCount: results.filter((r) => r.status === 'merged').length, pending: this.queue.length }
  }
}
