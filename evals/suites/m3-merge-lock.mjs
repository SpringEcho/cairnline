// SPDX-License-Identifier: MIT
// M3 MergeQueue cross-process lock fixtures (ADR-0038).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { WorktreeManager, MergeQueue } from '../../src/mission/worktree.js'
const gitRun = (cwd, args) => { const r = spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@local', ...args], { cwd, encoding: 'utf8', windowsHide: true }); if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr || r.stdout}`); return r.stdout.trim() }
const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), `cairnline-m3-lock-${prefix}-`))
const rm = (d) => { try { fs.rmSync(d, { recursive: true, force: true }) } catch {} }
function makeRepoAndBranch(prefix, attempt, file = 'a.txt', content = 'one\n') { const repo = tmp(prefix + '-repo'); gitRun(repo, ['init', '-b', 'main']); fs.writeFileSync(path.join(repo, 'base.txt'), 'base\n'); gitRun(repo, ['add', '-A']); gitRun(repo, ['commit', '-m', 'init']); const root = tmp(prefix + '-root'); const m = new WorktreeManager({ repoDir: repo, worktreeDir: path.join(root, 'workers') }); const w = m.create({ attemptId: attempt, baseRef: 'main' }); fs.writeFileSync(path.join(w.path, file), content); const c = m.commitWorktree(w.path, attempt); return { repo, root, w, c, cleanup: () => { rm(repo); rm(root) } } }
const qopts = (x, extra = {}) => ({ repoDir: x.repo, targetBranch: 'cairnline/integration', baseRef: 'main', worktreeDir: path.join(x.root, 'integration'), queueFile: path.join(x.root, 'queue.json'), ...extra })

export default {
  name: 'm3-merge-lock', version: '0.1.0',
  fixtures: [
    {
      id: 'merge-lock-stale-released',
      title: 'Stale lock is cleaned up and lock is released after enqueue',
      async run() {
        const x = makeRepoAndBranch('stale', 'st-1'); try {
          const q = new MergeQueue(qopts(x, { lockStaleMs: 20 })); const lock = q.lockPath; fs.mkdirSync(lock, { recursive: true }); const old = new Date(Date.now() - 5000); fs.utimesSync(lock, old, old)
          q.enqueue({ id: 'one', ref: x.c.branch })
          const pass = q.status().queue.length === 1 && fs.existsSync(lock) === false && fs.existsSync(q.queueFile)
          return { pass, baseline: 'crash leaves lock forever or lock not released after write', cairnline: `pending=${q.status().queue.length}; lockExistsAfter=${fs.existsSync(lock)}; queueFile=${fs.existsSync(q.queueFile)}` } } finally { x.cleanup() }
      },
    },
    {
      id: 'merge-lock-busy-queue-locked',
      title: 'Fresh lock makes enqueue fail QUEUE_LOCKED instead of racing; release allows enqueue',
      async run() {
        const x = makeRepoAndBranch('busy', 'busy-1'); try {
          const q = new MergeQueue(qopts(x, { lockTimeoutMs: 40, lockStaleMs: 60000 })); const lock = q.lockPath; fs.mkdirSync(lock, { recursive: true }); let code = null
          try { q.enqueue({ id: 'one', ref: x.c.branch }) } catch (e) { code = e.code }
          fs.rmSync(lock, { recursive: true, force: true }); q.enqueue({ id: 'one', ref: x.c.branch })
          const pass = code === 'QUEUE_LOCKED' && q.status().queue.length === 1
          return { pass, baseline: 'concurrent writers silently overwrite queue state', cairnline: `busyCode=${code}; pendingAfterRelease=${q.status().queue.length}` } } finally { x.cleanup() }
      },
    },
    {
      id: 'merge-lock-reload-under-lock',
      title: 'Two stale queue instances enqueue under lock without losing each other entries',
      async run() {
        const repo = tmp('reload-repo'); const root = tmp('reload-root'); try {
          gitRun(repo, ['init', '-b', 'main']); fs.writeFileSync(path.join(repo, 'base.txt'), 'base\n'); gitRun(repo, ['add', '-A']); gitRun(repo, ['commit', '-m', 'init']); const m = new WorktreeManager({ repoDir: repo, worktreeDir: path.join(root, 'workers') })
          const w1 = m.create({ attemptId: 'r1', baseRef: 'main' }); const w2 = m.create({ attemptId: 'r2', baseRef: 'main' }); fs.writeFileSync(path.join(w1.path, 'one.txt'), 'one\n'); const c1 = m.commitWorktree(w1.path, 'one'); fs.writeFileSync(path.join(w2.path, 'two.txt'), 'two\n'); const c2 = m.commitWorktree(w2.path, 'two')
          const opts = { repoDir: repo, targetBranch: 'cairnline/integration', baseRef: 'main', worktreeDir: path.join(root, 'integration'), queueFile: path.join(root, 'queue.json') }; const q1 = new MergeQueue(opts); const q2 = new MergeQueue(opts)
          q1.enqueue({ id: 'one', ref: c1.branch }); q2.enqueue({ id: 'two', ref: c2.branch }); const ids = new MergeQueue(opts).status().queue.map((x) => x.id)
          const pass = JSON.stringify(ids) === JSON.stringify(['one', 'two'])
          return { pass, baseline: 'second stale instance overwrites first instance enqueue', cairnline: `queueIds=${ids.join(',')}` } } finally { rm(repo); rm(root) }
      },
    },
    {
      id: 'merge-lock-processnext-waits',
      title: 'processNext waits for held lock, reloads and merges after release',
      async run() {
        const x = makeRepoAndBranch('wait', 'wait-1'); try {
          const q = new MergeQueue(qopts(x, { lockTimeoutMs: 1000, lockStaleMs: 60000 })); q.enqueue({ id: 'one', ref: x.c.branch }); const lock = q.lockPath; fs.mkdirSync(lock, { recursive: true })
          const pending = q.processNext(); setTimeout(() => fs.rmSync(lock, { recursive: true, force: true }), 50); const r = await pending
          const pass = r.status === 'merged' && q.status().integrated.length === 1 && !fs.existsSync(lock)
          return { pass, baseline: 'processNext races or fails while another writer holds lock', cairnline: `result=${r.status}; integrated=${q.status().integrated.length}; lockExistsAfter=${fs.existsSync(lock)}` } } finally { x.cleanup() }
      },
    },
  ],
}
