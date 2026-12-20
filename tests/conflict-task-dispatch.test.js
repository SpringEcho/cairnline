// SPDX-License-Identifier: MIT
// ADR-0044: materialize conflict escalation as a draft MissionRuntime mission.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { WorktreeManager, MergeQueue } from '../src/mission/worktree.js'
import { MissionRuntime } from '../src/mission/runtime.js'
const gitRun = (cwd, args) => { const r = spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@local', ...args], { cwd, encoding: 'utf8', windowsHide: true }); if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr || r.stdout}`); return r.stdout.trim() }
const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), `cairnline-dispatch-${prefix}-`))
const rm = (d) => { try { fs.rmSync(d, { recursive: true, force: true }) } catch {} }
function setup(t) {
  const repo = tmp('repo'); const root = tmp('root'); t.after(() => { rm(repo); rm(root) }); gitRun(repo, ['init', '-b', 'main']); fs.writeFileSync(path.join(repo, 'line.txt'), 'base\n'); gitRun(repo, ['add', '-A']); gitRun(repo, ['commit', '-m', 'init']); const m = new WorktreeManager({ repoDir: repo, worktreeDir: path.join(root, 'workers') })
  const w1 = m.create({ attemptId: 'c1', baseRef: 'main' }); const w2 = m.create({ attemptId: 'c2', baseRef: 'main' }); fs.writeFileSync(path.join(w1.path, 'line.txt'), 'one\n'); const c1 = m.commitWorktree(w1.path, 'one'); fs.writeFileSync(path.join(w2.path, 'line.txt'), 'two\n'); const c2 = m.commitWorktree(w2.path, 'two')
  const q = new MergeQueue({ repoDir: repo, targetBranch: 'cairnline/integration', baseRef: 'main', worktreeDir: path.join(root, 'integration'), queueFile: path.join(root, 'queue.json') }); q.enqueue({ id: 'one', ref: c1.branch }); q.enqueue({ id: 'two', ref: c2.branch, taskId: 't2', attemptId: 'att2' }); return q
}

test('dispatchConflictTask creates one draft mission with a bounded task, is idempotent, and returns null for missing item', async (t) => {
  const q = setup(t); await q.drain(); const rt = new MissionRuntime({ clock: () => 5000 })
  assert.equal(q.dispatchConflictTask({ runtime: rt, itemId: 'missing' }), null)
  const first = q.dispatchConflictTask({ runtime: rt, itemId: 'two' }); assert.equal(first.created, true); assert.equal(first.missionId, 'conflict-two'); assert.equal(first.taskId, 'conflict-task:two'); assert.equal(first.descriptor.escalationId, 'esc:two')
  const mission = rt.getMission('conflict-two'); assert.equal(mission.status, 'draft'); assert.equal(mission.createdBy, 'merge-queue')
  const state = rt.getState('conflict-two'); assert.equal(state.tasks.length, 1); assert.equal(state.tasks[0].id, 'conflict-task:two'); assert.equal(state.tasks[0].status, 'pending'); assert.equal(state.tasks[0].maxAttempts, 2)
  const second = q.dispatchConflictTask({ runtime: rt, itemId: 'two' }); assert.equal(second.created, false); assert.equal(rt.listMissions().length, 1)
  q.dispatchConflictTask({ runtime: rt, itemId: 'two', missionIdPrefix: 'custom' }); assert.equal(rt.getMission('custom-two')?.status, 'draft')
})

test('dispatchConflictTask returns null after resolver completed the conflict', async (t) => {
  const q = setup(t); await q.drain(); const rt = new MissionRuntime({ clock: () => 5000 })
  await q.drain({ resolve: async ({ worktreePath }) => { fs.writeFileSync(path.join(worktreePath, 'line.txt'), 'line=resolved\n') } })
  assert.equal(q.conflictTaskFor('two'), null); assert.equal(q.dispatchConflictTask({ runtime: rt, itemId: 'two' }), null); assert.equal(rt.listMissions().length, 0)
})

test('dispatchConflictTask autoStart:true explicitly arms and starts the conflict mission; default stays draft', async (t) => {
  const q = setup(t); await q.drain(); const rt = new MissionRuntime({ clock: () => 5000 })
  const draft = q.dispatchConflictTask({ runtime: rt, itemId: 'two', missionIdPrefix: 'draft' }); assert.equal(draft.started, false); assert.equal(rt.getMission('draft-two').status, 'draft')
  const started = q.dispatchConflictTask({ runtime: rt, itemId: 'two', missionIdPrefix: 'auto', autoStart: true }); assert.equal(started.created, true); assert.equal(started.started, true)
  assert.equal(rt.getMission('auto-two').status, 'running'); assert.equal(rt.getState('auto-two').tasks[0].status, 'ready')
  assert.equal(q.dispatchConflictTask({ runtime: rt, itemId: 'two', missionIdPrefix: 'auto', autoStart: true }).started, false)
})

test('conflict mission linkage is persisted and marked resolved when resolver or human resolves escalation', async (t) => {
  const q = setup(t); await q.drain(); const rt = new MissionRuntime({ clock: () => 5000 })
  q.dispatchConflictTask({ runtime: rt, itemId: 'two' }); const link = q.conflictMissionFor('two'); assert.equal(link.missionId, 'conflict-two'); assert.equal(link.state, 'draft'); assert.equal(link.taskId, 'conflict-task:two')
  const reopened = new MergeQueue({ repoDir: q.repoDir, targetBranch: q.targetBranch, baseRef: q.baseRef, worktreeDir: q.worktreeDir, queueFile: q.queueFile }); assert.equal(reopened.conflictMissionFor('two').missionId, 'conflict-two'); assert.equal(reopened.status().conflictMissions.two.state, 'draft')
  await q.drain({ resolve: async ({ worktreePath }) => { fs.writeFileSync(path.join(worktreePath, 'line.txt'), 'line=resolved\n') } }); const resolved = q.conflictMissionFor('two'); assert.equal(resolved.state, 'draft'); assert.equal(resolved.escalationResolved, true); assert.equal(resolved.completionAuthority, 'mission-runtime'); assert.ok(Number.isFinite(resolved.resolvedAt)); const reopenedAfterResolve = new MergeQueue({ repoDir: q.repoDir, targetBranch: q.targetBranch, baseRef: q.baseRef, worktreeDir: q.worktreeDir, queueFile: q.queueFile }).conflictMissionFor('two'); assert.equal(reopenedAfterResolve.state, 'draft'); assert.equal(reopenedAfterResolve.escalationResolved, true)
})

test('dispatchConflictTask respects queueFile lock and throws QUEUE_LOCKED without creating a mission', async (t) => {
  const q = setup(t); await q.drain(); const rt = new MissionRuntime({ clock: () => 5000 }); const lock = q.lockPath; fs.mkdirSync(lock, { recursive: true }); q.lockTimeoutMs = 40
  assert.throws(() => q.dispatchConflictTask({ runtime: rt, itemId: 'two' }), (e) => e.code === 'QUEUE_LOCKED')
  assert.equal(rt.listMissions().length, 0)
  fs.rmSync(lock, { recursive: true, force: true }); const r = q.dispatchConflictTask({ runtime: rt, itemId: 'two' }); assert.equal(r.created, true); assert.equal(rt.getMission('conflict-two').status, 'draft')
})
