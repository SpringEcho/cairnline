// SPDX-License-Identifier: MIT
// M3 worktree isolation + merge queue fixtures (ADR-0033).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { WorktreeManager, MergeQueue } from '../../src/mission/worktree.js'
import { MissionRuntime } from '../../src/mission/runtime.js'
import { MissionDriver, FunctionWorkerAdapter, FunctionEvaluator } from '../../src/mission/driver.js'
const gitRun = (cwd, args) => { const r = spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@local', ...args], { cwd, encoding: 'utf8', windowsHide: true }); if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr || r.stdout}`); return r.stdout.trim() }
const readNorm = (p) => fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n')
const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), `cairnline-m3-${prefix}-`))
const rm = (d) => { try { fs.rmSync(d, { recursive: true, force: true }) } catch {} }
function initRepo(prefix, files = { 'a.txt': 'base\n' }) { const repo = tmp(prefix); gitRun(repo, ['init', '-b', 'main']); for (const [n, c] of Object.entries(files)) fs.writeFileSync(path.join(repo, n), c); gitRun(repo, ['add', '-A']); gitRun(repo, ['commit', '-m', 'init']); return repo }

export default {
  name: 'm3-worktree-merge',
  version: '0.1.0',
  fixtures: [
    {
      id: 'worktree-isolation-basic',
      title: 'WorktreeManager creates independent worktree/branch per attempt, commits together, and removes cleanly',
      async run() {
        const repo = initRepo('wt'); const root = tmp('wt-root'); const dirs = [repo, root]
        try {
          const m = new WorktreeManager({ repoDir: repo, worktreeDir: root }); const a = m.create({ taskId: 'task-a', attemptId: 'att-a' }); const b = m.create({ taskId: 'task-b', attemptId: 'att-b' })
          fs.writeFileSync(path.join(a.path, 'a.txt'), 'from-a\n'); fs.writeFileSync(path.join(b.path, 'b.txt'), 'from-b\n')
          const ca = m.commitWorktree(a.path, 'task a'); const cb = m.commitWorktree(b.path, 'task b')
          const pass = m.isGitRepo() && a.path !== b.path && ca.changed && cb.changed && ca.commit !== cb.commit && ca.branch === a.branch && cb.branch === b.branch && readNorm(path.join(repo, 'a.txt')) === 'base\n' && !fs.existsSync(path.join(repo, 'b.txt')) && m.commitWorktree(a.path, 'noop').changed === false && m.list().some((w) => w.branch === a.branch) && m.list().some((w) => w.branch === b.branch) && m.remove(b.path) === true && !fs.existsSync(b.path)
          return { pass, baseline: 'workers edit shared checkout and collide', cairnline: `branches=${ca.branch},${cb.branch}; primaryClean=${!fs.existsSync(path.join(repo, 'b.txt'))}; commitNoop=${m.commitWorktree(a.path, 'noop').changed}` }
        } finally { dirs.forEach(rm) }
      },
    },
    {
      id: 'parallel-workers-independent-worktrees',
      title: 'Parallel driver workers each commit in their own worktree/branch, leaving the primary worktree untouched',
      async run() {
        const repo = initRepo('par'); const root = tmp('par-root'); const dirs = [repo, root]
        try {
          const m = new WorktreeManager({ repoDir: repo, worktreeDir: root }); const rt = new MissionRuntime({ clock: () => 1_000_000 })
          rt.createMission({ id: 'm', goal: 'parallel worktrees' }); rt.acceptPlan('m', { tasks: [{ id: 'a', goal: 'a', maxAttempts: 2 }, { id: 'b', goal: 'b', maxAttempts: 2 }] })
          rt.armMission('m', { expectedRevision: rt.getMission('m').revision }); rt.startMission('m', { expectedRevision: rt.getMission('m').revision })
          const commits = []
          const worker = new FunctionWorkerAdapter({ id: 'w', sessionId: ({ task }) => `s-${task.id}`, run: async ({ task, attempt }) => { const wt = m.create({ taskId: task.id, attemptId: attempt.id }); fs.writeFileSync(path.join(wt.path, `task-${task.id}.txt`), `done by ${task.id}\n`); const c = m.commitWorktree(wt.path, `complete ${task.id}`); commits.push({ taskId: task.id, ...c }); return { output: { branch: c.branch, commit: c.commit } } } })
          const ev = new FunctionEvaluator({ id: 'ev', evaluate: async ({ attempt }) => ({ verdict: 'pass', evidence: [{ hash: `sha256:${attempt.id}` }] }) })
          const r = await new MissionDriver({ runtime: rt }).runParallel('m', { worker, evaluator: ev, concurrency: 2 })
          const branches = m.list().map((w) => w.branch)
          const pass = r.status === 'completed' && r.maxConcurrent === 2 && commits.length === 2 && new Set(commits.map((c) => c.branch)).size === 2 && new Set(commits.map((c) => c.commit)).size === 2 && commits.every((c) => c.changed && !fs.existsSync(path.join(repo, `task-${c.taskId}.txt`))) && commits.every((c) => branches.includes(c.branch))
          return { pass, baseline: 'parallel workers share one working directory', cairnline: `status=${r.status}; maxConcurrent=${r.maxConcurrent}; independentBranches=${new Set(commits.map((c) => c.branch)).size}; primaryUntouched=${commits.every((c) => !fs.existsSync(path.join(repo, `task-${c.taskId}.txt`)))}` }
        } finally { dirs.forEach(rm) }
      },
    },
    {
      id: 'merge-queue-clean-integration',
      title: 'MergeQueue integrates multiple branch commits serially into an integration branch',
      async run() {
        const repo = initRepo('mq'); const root = tmp('mq-root'); const dirs = [repo, root]
        try {
          const m = new WorktreeManager({ repoDir: repo, worktreeDir: path.join(root, 'workers') }); const w1 = m.create({ attemptId: 'clean-1', baseRef: 'main' }); const w2 = m.create({ attemptId: 'clean-2', baseRef: 'main' })
          fs.writeFileSync(path.join(w1.path, 'one.txt'), 'one\n'); const c1 = m.commitWorktree(w1.path, 'one'); fs.writeFileSync(path.join(w2.path, 'two.txt'), 'two\n'); const c2 = m.commitWorktree(w2.path, 'two')
          const q = new MergeQueue({ repoDir: repo, targetBranch: 'cairnline/integration', baseRef: 'main', worktreeDir: path.join(root, 'integration') }); q.enqueue({ id: 'one', ref: c1.branch }); q.enqueue({ id: 'two', ref: c2.branch })
          const d = await q.drain(); const head = gitRun(repo, ['rev-parse', 'refs/heads/cairnline/integration'])
          const pass = d.integratedCount === 2 && d.pending === 0 && d.results.every((r) => r.status === 'merged' && r.mergeCommit) && readNorm(path.join(q.integrationPath, 'one.txt')) === 'one\n' && readNorm(path.join(q.integrationPath, 'two.txt')) === 'two\n' && q.status().integrated.length === 2 && head.length === 40 && readNorm(path.join(repo, 'a.txt')) === 'base\n'
          return { pass, baseline: 'no serial integration queue for worker branches', cairnline: `integrated=${d.integratedCount}; pending=${d.pending}; targetHead=${head.slice(0, 8)}; bothFiles=${readNorm(path.join(q.integrationPath, 'one.txt')).trim()},${readNorm(path.join(q.integrationPath, 'two.txt')).trim()}` }
        } finally { dirs.forEach(rm) }
      },
    },
    {
      id: 'merge-queue-conflict-resolved',
      title: 'MergeQueue aborts unresolved conflict cleanly, keeps item queued, and a resolver completes the merge commit in order',
      async run() {
        const repo = initRepo('mqx', { 'line.txt': 'line=base\n' }); const root = tmp('mqx-root'); const dirs = [repo, root]
        try {
          const m = new WorktreeManager({ repoDir: repo, worktreeDir: path.join(root, 'workers') }); const w1 = m.create({ attemptId: 'conf-1', baseRef: 'main' }); const w2 = m.create({ attemptId: 'conf-2', baseRef: 'main' })
          fs.writeFileSync(path.join(w1.path, 'line.txt'), 'line=one\n'); const c1 = m.commitWorktree(w1.path, 'one'); fs.writeFileSync(path.join(w2.path, 'line.txt'), 'line=two\n'); const c2 = m.commitWorktree(w2.path, 'two')
          const q = new MergeQueue({ repoDir: repo, targetBranch: 'cairnline/integration', baseRef: 'main', worktreeDir: path.join(root, 'integration') }); q.enqueue({ id: 'one', ref: c1.branch }); q.enqueue({ id: 'two', ref: c2.branch })
          const first = await q.drain(); const conflictOk = first.integratedCount === 1 && first.pending === 1 && first.results.at(-1).status === 'conflict' && JSON.stringify(first.results.at(-1).conflicts) === JSON.stringify(['line.txt']) && !fs.existsSync(path.join(q.integrationPath, '.git', 'MERGE_HEAD')) && readNorm(path.join(q.integrationPath, 'line.txt')) === 'line=one\n'
          const retried = await q.drain({ resolve: async ({ worktreePath, conflicts }) => { if (JSON.stringify(conflicts) !== JSON.stringify(['line.txt'])) throw new Error('bad conflicts'); fs.writeFileSync(path.join(worktreePath, 'line.txt'), 'line=resolved\n') } })
          const resolvedOk = retried.integratedCount === 1 && retried.pending === 0 && retried.results[0].status === 'merged' && JSON.stringify(retried.results[0].resolvedConflicts) === JSON.stringify(['line.txt']) && readNorm(path.join(q.integrationPath, 'line.txt')) === 'line=resolved\n' && q.status().integrated.length === 2 && readNorm(path.join(repo, 'line.txt')) === 'line=base\n'
          return { pass: conflictOk && resolvedOk, baseline: 'conflicts corrupt target or cannot be resolved/replayed in order', cairnline: `first=${first.results.at(-1).status}/${first.results.at(-1).conflicts?.join(',')}; pending=${first.pending}; retried=${retried.results[0]?.status}; resolvedFile=${readNorm(path.join(q.integrationPath, 'line.txt')).trim()}; integrated=${q.status().integrated.length}` }
        } finally { dirs.forEach(rm) }
      },
    },
  ],
}
