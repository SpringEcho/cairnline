// SPDX-License-Identifier: MIT
// M3 cross-process MergeQueue lock and reload-under-lock tests (ADR-0038).
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { WorktreeManager, MergeQueue } from '../src/mission/worktree.js'
const gitRun = (cwd, args) => { const r = spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@local', ...args], { cwd, encoding: 'utf8', windowsHide: true }); if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr || r.stdout}`); return r.stdout.trim() }
const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), `cairnline-lock-${prefix}-`))
const rm = (d) => { try { fs.rmSync(d, { recursive: true, force: true }) } catch {} }
function repoWithBranch(t, prefix, attempt, file = 'a.txt', content = 'one\n') { const repo = tmp(prefix + '-repo'); gitRun(repo, ['init', '-b', 'main']); fs.writeFileSync(path.join(repo, 'base.txt'), 'base\n'); gitRun(repo, ['add', '-A']); gitRun(repo, ['commit', '-m', 'init']); const root = tmp(prefix + '-root'); const m = new WorktreeManager({ repoDir: repo, worktreeDir: path.join(root, 'workers') }); const w = m.create({ attemptId: attempt, baseRef: 'main' }); fs.writeFileSync(path.join(w.path, file), content); const c = m.commitWorktree(w.path, attempt); t.after(() => { rm(repo); rm(root) }); return { repo, root, w, c } }

test('stale lock is cleaned up and lock is released after enqueue', (t) => {
  const { repo, root, c } = repoWithBranch(t, 'stale', 'st-1'); const qf = path.join(root, 'queue.json')
  const q = new MergeQueue({ repoDir: repo, targetBranch: 'cairnline/integration', baseRef: 'main', worktreeDir: path.join(root, 'integration'), queueFile: qf, lockStaleMs: 20 })
  const lock = qf + '.lock'; fs.mkdirSync(lock, { recursive: true }); const old = new Date(Date.now() - 5000); fs.utimesSync(lock, old, old)
  q.enqueue({ id: 'one', ref: c.branch })
  assert.equal(q.status().queue.length, 1); assert.equal(fs.existsSync(lock), false, 'lock removed after enqueue'); assert.ok(fs.existsSync(qf))
})

test('fresh lock makes enqueue fail with QUEUE_LOCKED instead of racing', (t) => {
  const { repo, root, c } = repoWithBranch(t, 'busy', 'busy-1'); const qf = path.join(root, 'queue.json')
  const q = new MergeQueue({ repoDir: repo, targetBranch: 'cairnline/integration', baseRef: 'main', worktreeDir: path.join(root, 'integration'), queueFile: qf, lockTimeoutMs: 40, lockStaleMs: 60000 })
  const lock = qf + '.lock'; fs.mkdirSync(lock, { recursive: true })
  assert.throws(() => q.enqueue({ id: 'one', ref: c.branch }), (e) => e.code === 'QUEUE_LOCKED')
  fs.rmSync(lock, { recursive: true, force: true })
  q.enqueue({ id: 'one', ref: c.branch }); assert.equal(q.status().queue.length, 1)
})

test('enqueue reloads latest queue file under lock so two queue instances do not lose each other enqueue', (t) => {
  const a = repoWithBranch(t, 'reload-a', 'ra-1', 'a.txt', 'a\n'); const b = repoWithBranch(t, 'reload-b', 'rb-1', 'b.txt', 'b\n')
  // Two branches in one repo for a single queue.
  const repo = tmp('reload-repo'); gitRun(repo, ['init', '-b', 'main']); fs.writeFileSync(path.join(repo, 'base.txt'), 'base\n'); gitRun(repo, ['add', '-A']); gitRun(repo, ['commit', '-m', 'init'])
  const root = tmp('reload-root'); const m = new WorktreeManager({ repoDir: repo, worktreeDir: path.join(root, 'workers') }); const w1 = m.create({ attemptId: 'r1', baseRef: 'main' }); const w2 = m.create({ attemptId: 'r2', baseRef: 'main' })
  fs.writeFileSync(path.join(w1.path, 'one.txt'), 'one\n'); const c1 = m.commitWorktree(w1.path, 'one'); fs.writeFileSync(path.join(w2.path, 'two.txt'), 'two\n'); const c2 = m.commitWorktree(w2.path, 'two')
  const opts = { repoDir: repo, targetBranch: 'cairnline/integration', baseRef: 'main', worktreeDir: path.join(root, 'integration'), queueFile: path.join(root, 'queue.json') }
  const q1 = new MergeQueue(opts); const q2 = new MergeQueue(opts) // q2 snapshot is empty
  q1.enqueue({ id: 'one', ref: c1.branch }); q2.enqueue({ id: 'two', ref: c2.branch })
  const q3 = new MergeQueue(opts); assert.deepEqual(q3.status().queue.map((x) => x.id), ['one', 'two']); rm(repo); rm(root)
  void a; void b
})

test('processNext waits for a held lock, then reloads and merges', async (t) => {
  const { repo, root, c } = repoWithBranch(t, 'wait', 'wait-1'); const qf = path.join(root, 'queue.json')
  const opts = { repoDir: repo, targetBranch: 'cairnline/integration', baseRef: 'main', worktreeDir: path.join(root, 'integration'), queueFile: qf, lockTimeoutMs: 1000, lockStaleMs: 60000 }
  const q = new MergeQueue(opts); q.enqueue({ id: 'one', ref: c.branch })
  const lock = qf + '.lock'; fs.mkdirSync(lock, { recursive: true })
  const pending = q.processNext()
  setTimeout(() => fs.rmSync(lock, { recursive: true, force: true }), 50)
  const result = await pending
  assert.equal(result.status, 'merged'); assert.equal(q.status().integrated.length, 1); assert.equal(fs.existsSync(lock), false)
})
