// SPDX-License-Identifier: MIT
// M3 stale worktree/branch cleanup + idempotent enqueue fixtures (ADR-0037).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { WorktreeManager, MergeQueue } from '../../src/mission/worktree.js'
const gitRun = (cwd, args) => { const r = spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@local', ...args], { cwd, encoding: 'utf8', windowsHide: true }); if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr || r.stdout}`); return r.stdout.trim() }
const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), `cairnline-m3-${prefix}-`))
const rm = (d) => { try { fs.rmSync(d, { recursive: true, force: true }) } catch {} }
function initRepo(prefix) { const repo = tmp(prefix); gitRun(repo, ['init', '-b', 'main']); fs.writeFileSync(path.join(repo, 'a.txt'), 'base\n'); gitRun(repo, ['add', '-A']); gitRun(repo, ['commit', '-m', 'init']); return repo }

export default {
  name: 'm3-stale-cleanup', version: '0.1.0',
  fixtures: [
    {
      id: 'stale-cleanup-active-kept',
      title: 'pruneStale removes inactive worktrees/branches while keeping activeIds',
      async run() {
        const repo = initRepo('prune'); const root = tmp('prune-root'); try {
          const m = new WorktreeManager({ repoDir: repo, worktreeDir: root }); const a = m.create({ attemptId: 'stale-a', baseRef: 'main' }); const b = m.create({ attemptId: 'active-b', baseRef: 'main' })
          const r = m.pruneStale({ activeIds: ['active-b'], now: Date.now() + 100000, maxAgeMs: 0 })
          const pass = JSON.stringify(r.removed.map((x) => x.attemptId)) === JSON.stringify(['stale-a']) && !fs.existsSync(a.path) && fs.existsSync(b.path) && gitRun(repo, ['branch', '--list', a.branch]) === '' && gitRun(repo, ['branch', '--list', b.branch]).includes(b.branch) && r.kept.some((k) => k.attemptId === 'active-b' && k.reason === 'active')
          return { pass, baseline: 'stale attempt worktrees and branches accumulate forever', cairnline: `removed=${r.removed.map((x) => x.attemptId).join(',')}; keptActive=${r.kept.map((k) => k.attemptId + ':' + k.reason).join(',')}; branchDeleted=${gitRun(repo, ['branch', '--list', a.branch]) === ''}` } } finally { rm(repo); rm(root) }
      },
    },
    {
      id: 'stale-cleanup-age-and-integration',
      title: 'pruneStale honors maxAgeMs and never removes the MergeQueue integration worktree',
      async run() {
        const repo = initRepo('pruneage'); const root = tmp('pruneage-root'); try {
          const m = new WorktreeManager({ repoDir: repo, worktreeDir: path.join(root, 'workers') }); const old = m.create({ attemptId: 'old-1', baseRef: 'main' }); const young = m.create({ attemptId: 'young-1', baseRef: 'main' })
          const now = Date.now(); const oldTime = new Date(now - 10_000); fs.utimesSync(old.path, oldTime, oldTime); fs.utimesSync(young.path, new Date(now), new Date(now))
          const q = new MergeQueue({ repoDir: repo, targetBranch: 'cairnline/integration', baseRef: 'main', worktreeDir: path.join(root, 'workers') }); q.enqueue({ id: 'noop', ref: old.branch }); const integration = q._ensureIntegration()
          const r = m.pruneStale({ now, maxAgeMs: 5000 })
          const pass = JSON.stringify(r.removed.map((x) => x.attemptId)) === JSON.stringify(['old-1']) && r.kept.some((k) => k.attemptId === 'young-1' && k.reason === 'young') && fs.existsSync(integration) && fs.existsSync(young.path) && !fs.existsSync(old.path)
          return { pass, baseline: 'age policy or integration worktree not protected', cairnline: `removed=${r.removed.map((x) => x.attemptId).join(',')}; kept=${r.kept.map((k) => k.attemptId + ':' + k.reason).join(',')}; integrationKept=${fs.existsSync(integration)}` } } finally { rm(repo); rm(root) }
      },
    },
    {
      id: 'merge-enqueue-idempotent',
      title: 'MergeQueue.enqueue deduplicates pending and already-integrated ids',
      async run() {
        const repo = initRepo('idem'); const root = tmp('idem-root'); try {
          const m = new WorktreeManager({ repoDir: repo, worktreeDir: path.join(root, 'workers') }); const w = m.create({ attemptId: 'idem-1', baseRef: 'main' }); fs.writeFileSync(path.join(w.path, 'one.txt'), 'one\n'); const c = m.commitWorktree(w.path, 'one')
          const q = new MergeQueue({ repoDir: repo, targetBranch: 'cairnline/integration', baseRef: 'main', worktreeDir: path.join(root, 'integration'), queueFile: path.join(root, 'queue.json') })
          q.enqueue({ id: 'same-id', ref: c.branch }); q.enqueue({ id: 'same-id', ref: c.branch }); const pendingCount = q.status().queue.length; const merged = await q.drain(); q.enqueue({ id: 'same-id', ref: c.branch })
          const pass = pendingCount === 1 && merged.integratedCount === 1 && q.status().queue.length === 0 && q.status().integrated.length === 1
          return { pass, baseline: 'duplicate enqueue re-adds or re-merges the same integration item', cairnline: `pendingAfterDup=${pendingCount}; integrated=${merged.integratedCount}; pendingAfterMergedDup=${q.status().queue.length}; integratedFinal=${q.status().integrated.length}` } } finally { rm(repo); rm(root) }
      },
    },
  ],
}
