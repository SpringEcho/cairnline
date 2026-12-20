// SPDX-License-Identifier: MIT
// ADR-0043: escalation notifier + conflict task descriptor fixtures.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { WorktreeManager, MergeQueue } from '../../src/mission/worktree.js'
const gitRun = (cwd, args) => { const r = spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@local', ...args], { cwd, encoding: 'utf8', windowsHide: true }); if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr || r.stdout}`); return r.stdout.trim() }
const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), `cairnline-m3-ct-${prefix}-`))
const rm = (d) => { try { fs.rmSync(d, { recursive: true, force: true }) } catch {} }
function setup() {
  const repo = tmp('repo'); const root = tmp('root'); gitRun(repo, ['init', '-b', 'main']); fs.writeFileSync(path.join(repo, 'line.txt'), 'base\n'); gitRun(repo, ['add', '-A']); gitRun(repo, ['commit', '-m', 'init']); const m = new WorktreeManager({ repoDir: repo, worktreeDir: path.join(root, 'workers') })
  const w1 = m.create({ attemptId: 'c1', baseRef: 'main' }); const w2 = m.create({ attemptId: 'c2', baseRef: 'main' }); fs.writeFileSync(path.join(w1.path, 'line.txt'), 'one\n'); const c1 = m.commitWorktree(w1.path, 'one'); fs.writeFileSync(path.join(w2.path, 'line.txt'), 'two\n'); const c2 = m.commitWorktree(w2.path, 'two'); return { repo, root, c1, c2, cleanup: () => { rm(repo); rm(root) } }
}
const opts = (x, extra = {}) => ({ repoDir: x.repo, targetBranch: 'cairnline/integration', baseRef: 'main', worktreeDir: path.join(x.root, 'integration'), queueFile: path.join(x.root, 'queue.json'), ...extra })

export default {
  name: 'm3-escalation-task', version: '0.1.0',
  fixtures: [
    {
      id: 'escalation-notify-task',
      title: 'onEscalation notifies once per open escalation; conflictTaskFor returns bounded descriptor; reuse does not re-notify',
      async run() {
        const x = setup(); try {
          const notified = []; const q = new MergeQueue(opts(x, { onEscalation: (e) => notified.push(e) })); q.enqueue({ id: 'one', ref: x.c1.branch }); q.enqueue({ id: 'two', ref: x.c2.branch, taskId: 't2', attemptId: 'att2' })
          await q.drain(); const task = q.conflictTaskFor('two'); await q.drain()
          const pass = notified.length === 1 && notified[0].id === 'esc:two' && JSON.stringify(notified[0].conflicts) === JSON.stringify(['line.txt']) && task?.id === 'conflict-task:two' && task?.kind === 'conflict-resolution' && task?.taskId === 't2' && task?.attemptId === 'att2' && task?.maxAttempts === 2 && JSON.stringify(task?.allowedActions) === JSON.stringify(['read', 'edit', 'test']) && task?.ref === x.c2.branch && q.conflictTaskFor('missing') === null
          return { pass, baseline: 'no push notification or bounded conflict task for HITL solver', cairnline: `notified=${notified.length} (${notified[0]?.id}); task=${task?.id}; actions=${task?.allowedActions?.join(',')}; reusedNoNotify=${notified.length === 1}` } } finally { x.cleanup() }
      },
    },
    {
      id: 'escalation-task-cleared-after-resolve',
      title: 'Throwing onEscalation is isolated; conflictTaskFor becomes null after resolver completes merge',
      async run() {
        const x = setup(); try {
          let calls = 0; const q = new MergeQueue(opts(x, { onEscalation: () => { calls++; throw new Error('notify down') } })); q.enqueue({ id: 'one', ref: x.c1.branch }); q.enqueue({ id: 'two', ref: x.c2.branch })
          const first = await q.drain(); const hadTask = Boolean(q.conflictTaskFor('two')); const retried = await q.drain({ resolve: async ({ worktreePath }) => { fs.writeFileSync(path.join(worktreePath, 'line.txt'), 'line=resolved\n') } })
          const pass = first.results.at(-1).status === 'conflict' && calls === 1 && hadTask && retried.results[0].status === 'merged' && q.conflictTaskFor('two') === null
          return { pass, baseline: 'notifier failure breaks conflict handling or task stays open after resolve', cairnline: `first=${first.results.at(-1).status}; notifyCalls=${calls}; hadTask=${hadTask}; retry=${retried.results[0].status}; taskAfterResolve=${q.conflictTaskFor('two')}` } } finally { x.cleanup() }
      },
    },
  ],
}
