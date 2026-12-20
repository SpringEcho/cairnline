// SPDX-License-Identifier: MIT
// M3 stale worktree/branch cleanup + idempotent queue enqueue tests (ADR-0037).
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { WorktreeManager, MergeQueue } from '../src/mission/worktree.js'
const gitRun = (cwd, args) => { const r = spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@local', ...args], { cwd, encoding: 'utf8', windowsHide: true }); if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr || r.stdout}`); return r.stdout.trim() }
function tmp(t, prefix) { const dir = fs.mkdtempSync(path.join(os.tmpdir(), `cairnline-${prefix}-`)); t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }) } catch {} }); return dir }
function initRepo(t, prefix) { const repo = tmp(t, prefix); gitRun(repo, ['init', '-b', 'main']); fs.writeFileSync(path.join(repo, 'a.txt'), 'base\n'); gitRun(repo, ['add', '-A']); gitRun(repo, ['commit', '-m', 'init']); return repo }

test('pruneStale removes inactive stale worktrees and branches but keeps activeIds', (t) => {
  const repo = initRepo(t, 'prune1'); const root = tmp(t, 'prune1-root'); const m = new WorktreeManager({ repoDir: repo, worktreeDir: root })
  const a = m.create({ attemptId: 'stale-a', baseRef: 'main' }); const b = m.create({ attemptId: 'active-b', baseRef: 'main' })
  const result = m.pruneStale({ activeIds: ['active-b'], now: Date.now() + 100000, maxAgeMs: 0 })
  assert.deepEqual(result.removed.map((x) => x.attemptId), ['stale-a']); assert.equal(result.checked, 2)
  assert.equal(fs.existsSync(a.path), false); assert.equal(fs.existsSync(b.path), true)
  assert.equal(gitRun(repo, ['branch', '--list', a.branch]), ''); assert.ok(gitRun(repo, ['branch', '--list', b.branch]).includes(b.branch))
  assert.ok(result.kept.some((k) => k.attemptId === 'active-b' && k.reason === 'active'))
})

test('pruneStale honors maxAgeMs for recent worktrees and never removes integration worktree', (t) => {
  const repo = initRepo(t, 'prune2'); const root = tmp(t, 'prune2-root'); const m = new WorktreeManager({ repoDir: repo, worktreeDir: path.join(root, 'workers') })
  const old = m.create({ attemptId: 'old-1', baseRef: 'main' }); const young = m.create({ attemptId: 'young-1', baseRef: 'main' })
  const now = Date.now(); const oldTime = new Date(now - 10_000)
  fs.utimesSync(old.path, oldTime, oldTime); fs.utimesSync(young.path, new Date(now), new Date(now))
  const q = new MergeQueue({ repoDir: repo, targetBranch: 'cairnline/integration', baseRef: 'main', worktreeDir: path.join(root, 'workers') })
  q.enqueue({ id: 'noop', ref: old.branch })
  // Creating integration worktree is enough for this test to ensure it is skipped by pruneStale.
  const integration = q._ensureIntegration()
  const res = m.pruneStale({ now, maxAgeMs: 5000 })
  assert.deepEqual(res.removed.map((x) => x.attemptId), ['old-1']); assert.ok(res.kept.some((k) => k.attemptId === 'young-1' && k.reason === 'young'))
  assert.equal(fs.existsSync(integration), true); assert.equal(fs.existsSync(young.path), true)
})

test('MergeQueue.enqueue is idempotent for pending and already-integrated ids', async (t) => {
  const repo = initRepo(t, 'idem'); const root = tmp(t, 'idem-root'); const m = new WorktreeManager({ repoDir: repo, worktreeDir: path.join(root, 'workers') })
  const w1 = m.create({ attemptId: 'idem-1', baseRef: 'main' }); fs.writeFileSync(path.join(w1.path, 'one.txt'), 'one\n'); const c = m.commitWorktree(w1.path, 'one')
  const q = new MergeQueue({ repoDir: repo, targetBranch: 'cairnline/integration', baseRef: 'main', worktreeDir: path.join(root, 'integration'), queueFile: path.join(root, 'queue.json') })
  const e1 = q.enqueue({ id: 'same-id', ref: c.branch }); const e2 = q.enqueue({ id: 'same-id', ref: c.branch })
  assert.equal(q.status().queue.length, 1); assert.equal(e2.id, e1.id)
  const merged = await q.drain(); assert.equal(merged.integratedCount, 1)
  q.enqueue({ id: 'same-id', ref: c.branch }); assert.equal(q.status().queue.length, 0); assert.equal(q.status().integrated.length, 1)
})
