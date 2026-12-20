// SPDX-License-Identifier: MIT
// ADR-0039: MissionSupervisor tick integrates periodic stale worktree pruning.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { WorktreeManager, MergeQueue } from '../src/mission/worktree.js'
import { MissionRuntime } from '../src/mission/runtime.js'
import { MissionSupervisor } from '../src/mission/supervisor.js'
const gitRun = (cwd, args) => { const r = spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@local', ...args], { cwd, encoding: 'utf8', windowsHide: true }); if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr || r.stdout}`); return r.stdout.trim() }
const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), `cairnline-sup-prune-${prefix}-`))
const rm = (d) => { try { fs.rmSync(d, { recursive: true, force: true }) } catch {} }
function initRepo(prefix) { const repo = tmp(prefix); gitRun(repo, ['init', '-b', 'main']); fs.writeFileSync(path.join(repo, 'a.txt'), 'base\n'); gitRun(repo, ['add', '-A']); gitRun(repo, ['commit', '-m', 'init']); return repo }
function activeMission(now = Date.now()) { const rt = new MissionRuntime({ clock: () => now }); rt.createMission({ id: 'm', goal: 'prune' }); rt.acceptPlan('m', { tasks: [{ id: 'a', goal: 'work', maxAttempts: 2 }] }); rt.armMission('m', { expectedRevision: rt.getMission('m').revision }); rt.startMission('m', { expectedRevision: rt.getMission('m').revision }); const attempt = rt.claimTask('a', { workerId: 'w', sessionId: 's', missionId: 'm', ttlMs: 60000 }); return { rt, attempt } }

test('tick prunes stale worker worktrees/branches while protecting active attempt worktree', async (t) => {
  const repo = initRepo('active'); const root = tmp('active-root'); t.after(() => { rm(repo); rm(root) })
  const m = new WorktreeManager({ repoDir: repo, worktreeDir: root }); const { rt, attempt } = activeMission(); const stale = m.create({ attemptId: 'stale-1', baseRef: 'main' }); const active = m.create({ attemptId: attempt.id, baseRef: 'main' })
  const sup = new MissionSupervisor({ runtime: rt, worktreeManager: m, worktreeMaxAgeMs: 0 }); const tick = await sup.tick({ now: Date.now() })
  assert.deepEqual(tick.prunedWorktrees.removedIds, ['stale-1']); assert.equal(fs.existsSync(stale.path), false); assert.equal(fs.existsSync(active.path), true)
  assert.equal(gitRun(repo, ['branch', '--list', stale.branch]), ''); assert.ok(gitRun(repo, ['branch', '--list', active.branch]).includes(active.branch))
  assert.ok(tick.prunedWorktrees.keptItems.some((k) => k.attemptId === attempt.id && k.reason === 'active'))
})

test('tick honors worktreeMaxAgeMs and never prunes integration worktree', async (t) => {
  const repo = initRepo('age'); const root = tmp('age-root'); t.after(() => { rm(repo); rm(root) })
  const m = new WorktreeManager({ repoDir: repo, worktreeDir: path.join(root, 'workers') }); const { rt } = activeMission()
  const old = m.create({ attemptId: 'old-1', baseRef: 'main' }); const young = m.create({ attemptId: 'young-1', baseRef: 'main' })
  const now = Date.now(); const oldTime = new Date(now - 10_000); fs.utimesSync(old.path, oldTime, oldTime); fs.utimesSync(young.path, new Date(now), new Date(now))
  const q = new MergeQueue({ repoDir: repo, targetBranch: 'cairnline/integration', baseRef: 'main', worktreeDir: path.join(root, 'workers') }); q.enqueue({ id: 'noop', ref: old.branch }); const integration = q._ensureIntegration()
  const tick = await new MissionSupervisor({ runtime: rt, worktreeManager: m, worktreeMaxAgeMs: 5000 }).tick({ now })
  assert.deepEqual(tick.prunedWorktrees.removedIds, ['old-1']); assert.equal(fs.existsSync(integration), true); assert.equal(fs.existsSync(young.path), true); assert.ok(tick.prunedWorktrees.keptItems.some((k) => k.attemptId === 'young-1' && k.reason === 'young'))
})

test('tick without worktreeManager keeps prunedWorktrees null', async () => {
  const { rt } = activeMission(); const tick = await new MissionSupervisor({ runtime: rt }).tick({ now: Date.now() })
  assert.equal(tick.prunedWorktrees, null)
})
