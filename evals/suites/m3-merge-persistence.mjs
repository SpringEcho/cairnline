// SPDX-License-Identifier: MIT
// M3 durable MergeQueue + auto-enqueue fixtures (ADR-0034).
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
  name: 'm3-merge-persistence',
  version: '0.1.0',
  fixtures: [
    {
      id: 'merge-queue-persist-resume',
      title: 'MergeQueue persists queue/integrated/history; reopened queue resumes remaining items',
      async run() {
        const repo = initRepo('persist'); const root = tmp('persist-root'); const dirs = [repo, root]
        try {
          const m = new WorktreeManager({ repoDir: repo, worktreeDir: path.join(root, 'workers') }); const w1 = m.create({ attemptId: 'p1', baseRef: 'main' }); const w2 = m.create({ attemptId: 'p2', baseRef: 'main' })
          fs.writeFileSync(path.join(w1.path, 'one.txt'), 'one\n'); const c1 = m.commitWorktree(w1.path, 'one'); fs.writeFileSync(path.join(w2.path, 'two.txt'), 'two\n'); const c2 = m.commitWorktree(w2.path, 'two')
          const qf = path.join(root, 'queue.json'); const opts = { repoDir: repo, targetBranch: 'cairnline/integration', baseRef: 'main', worktreeDir: path.join(root, 'integration'), queueFile: qf }
          const q = new MergeQueue(opts); q.enqueue({ id: 'one', ref: c1.branch }); q.enqueue({ id: 'two', ref: c2.branch }); const first = await q.processNext()
          const reopened = new MergeQueue(opts); const resumed = await reopened.processNext(); const again = new MergeQueue(opts)
          const pass = first.status === 'merged' && fs.existsSync(qf) && reopened.status().queue.length === 0 && resumed.status === 'merged' && reopened.status().integrated.length === 2 && again.status().integrated.length === 2 && readNorm(path.join(reopened.integrationPath, 'one.txt')) === 'one\n' && readNorm(path.join(reopened.integrationPath, 'two.txt')) === 'two\n'
          return { pass, baseline: 'in-memory queue loses pending items on restart', cairnline: `queueFile=${fs.existsSync(qf)}; first=${first.status}; resumed=${resumed.status}; integrated=${again.status().integrated.length}` }
        } finally { dirs.forEach(rm) }
      },
    },
    {
      id: 'merge-conflict-survives-restart',
      title: 'Conflicted item stays persisted at queue head across reopen and resolves after restart',
      async run() {
        const repo = initRepo('confpersist', { 'line.txt': 'line=base\n' }); const root = tmp('confpersist-root'); const dirs = [repo, root]
        try {
          const m = new WorktreeManager({ repoDir: repo, worktreeDir: path.join(root, 'workers') }); const w1 = m.create({ attemptId: 'c1', baseRef: 'main' }); const w2 = m.create({ attemptId: 'c2', baseRef: 'main' })
          fs.writeFileSync(path.join(w1.path, 'line.txt'), 'line=one\n'); const c1 = m.commitWorktree(w1.path, 'one'); fs.writeFileSync(path.join(w2.path, 'line.txt'), 'line=two\n'); const c2 = m.commitWorktree(w2.path, 'two')
          const qf = path.join(root, 'queue.json'); const opts = { repoDir: repo, targetBranch: 'cairnline/integration', baseRef: 'main', worktreeDir: path.join(root, 'integration'), queueFile: qf }
          const q = new MergeQueue(opts); q.enqueue({ id: 'one', ref: c1.branch }); q.enqueue({ id: 'two', ref: c2.branch }); const first = await q.drain()
          const reopened = new MergeQueue(opts); const headPersisted = reopened.status().queue[0]?.id === 'two' && reopened.status().history.at(-1)?.status === 'conflict'
          const retried = await reopened.drain({ resolve: async ({ worktreePath }) => { fs.writeFileSync(path.join(worktreePath, 'line.txt'), 'line=resolved\n') } })
          const pass = first.integratedCount === 1 && first.pending === 1 && first.results.at(-1).status === 'conflict' && headPersisted && retried.integratedCount === 1 && retried.pending === 0 && retried.results[0].status === 'merged' && readNorm(path.join(reopened.integrationPath, 'line.txt')) === 'line=resolved\n' && new MergeQueue(opts).status().integrated.length === 2
          return { pass, baseline: 'conflict or queue state lost on process restart', cairnline: `first=${first.results.at(-1).status}; persistedHead=${headPersisted}; retry=${retried.results[0]?.status}; integrated=${new MergeQueue(opts).status().integrated.length}` }
        } finally { dirs.forEach(rm) }
      },
    },
    {
      id: 'parallel-driver-auto-merge',
      title: 'runParallel auto-enqueues passing worker branch outputs and drains merge queue into integration branch',
      async run() {
        const repo = initRepo('automerge'); const root = tmp('automerge-root'); const dirs = [repo, root]
        try {
          const m = new WorktreeManager({ repoDir: repo, worktreeDir: path.join(root, 'workers') }); const qf = path.join(root, 'queue.json')
          const q = new MergeQueue({ repoDir: repo, targetBranch: 'cairnline/integration', baseRef: 'main', worktreeDir: path.join(root, 'integration'), queueFile: qf })
          const rt = new MissionRuntime({ clock: () => 1_000_000 }); rt.createMission({ id: 'm', goal: 'auto merge' }); rt.acceptPlan('m', { tasks: [{ id: 'a', goal: 'a', maxAttempts: 2 }, { id: 'b', goal: 'b', maxAttempts: 2 }] })
          rt.armMission('m', { expectedRevision: rt.getMission('m').revision }); rt.startMission('m', { expectedRevision: rt.getMission('m').revision })
          const worker = new FunctionWorkerAdapter({ id: 'w', sessionId: ({ task }) => `s-${task.id}`, run: async ({ task, attempt }) => { const wt = m.create({ taskId: task.id, attemptId: attempt.id, baseRef: 'main' }); fs.writeFileSync(path.join(wt.path, `${task.id}.txt`), `auto ${task.id}\n`); const c = m.commitWorktree(wt.path, `auto ${task.id}`); return { output: { branch: c.branch, commit: c.commit } } } })
          const evaluator = new FunctionEvaluator({ id: 'ev', evaluate: async ({ attempt }) => ({ verdict: 'pass', evidence: [{ hash: `sha256:${attempt.id}` }] }) })
          const result = await new MissionDriver({ runtime: rt }).runParallel('m', { worker, evaluator, concurrency: 2, mergeQueue: q })
          const pass = result.status === 'completed' && result.mergeResults.length === 2 && result.mergeResults.every((r) => r.status === 'merged') && result.mergePending === 0 && q.status().integrated.length === 2 && q.status().queue.length === 0 && readNorm(path.join(q.integrationPath, 'a.txt')) === 'auto a\n' && readNorm(path.join(q.integrationPath, 'b.txt')) === 'auto b\n' && readNorm(path.join(repo, 'a.txt')) === 'base\n' && !fs.existsSync(path.join(repo, 'b.txt')) && new MergeQueue({ repoDir: repo, targetBranch: 'cairnline/integration', baseRef: 'main', worktreeDir: path.join(root, 'integration'), queueFile: qf }).status().integrated.length === 2
          return { pass, baseline: 'merged branches never reach integration branch automatically', cairnline: `status=${result.status}; mergeResults=${result.mergeResults.map((r) => r.status).join(',')}; pending=${result.mergePending}; integrated=${q.status().integrated.length}` }
        } finally { dirs.forEach(rm) }
      },
    },
  ],
}
