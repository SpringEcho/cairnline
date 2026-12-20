// SPDX-License-Identifier: MIT
// ADR-0044: conflict escalation materialized as draft MissionRuntime mission.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { WorktreeManager, MergeQueue } from '../../src/mission/worktree.js'
import { MissionRuntime } from '../../src/mission/runtime.js'
const gitRun = (cwd, args) => { const r = spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@local', ...args], { cwd, encoding: 'utf8', windowsHide: true }); if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr || r.stdout}`); return r.stdout.trim() }
const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), `cairnline-m3-dispatch-${prefix}-`))
const rm = (d) => { try { fs.rmSync(d, { recursive: true, force: true }) } catch {} }
function setup() {
  const repo = tmp('repo'); const root = tmp('root'); gitRun(repo, ['init', '-b', 'main']); fs.writeFileSync(path.join(repo, 'line.txt'), 'base\n'); gitRun(repo, ['add', '-A']); gitRun(repo, ['commit', '-m', 'init']); const m = new WorktreeManager({ repoDir: repo, worktreeDir: path.join(root, 'workers') })
  const w1 = m.create({ attemptId: 'c1', baseRef: 'main' }); const w2 = m.create({ attemptId: 'c2', baseRef: 'main' }); fs.writeFileSync(path.join(w1.path, 'line.txt'), 'one\n'); const c1 = m.commitWorktree(w1.path, 'one'); fs.writeFileSync(path.join(w2.path, 'line.txt'), 'two\n'); const c2 = m.commitWorktree(w2.path, 'two')
  const q = new MergeQueue({ repoDir: repo, targetBranch: 'cairnline/integration', baseRef: 'main', worktreeDir: path.join(root, 'integration'), queueFile: path.join(root, 'queue.json') }); q.enqueue({ id: 'one', ref: c1.branch }); q.enqueue({ id: 'two', ref: c2.branch, taskId: 't2' }); return { q, cleanup: () => { rm(repo); rm(root) } }
}

export default {
  name: 'm3-conflict-task-dispatch', version: '0.1.0',
  fixtures: [
    {
      id: 'dispatch-conflict-task-idempotent',
      title: 'dispatchConflictTask creates one draft mission with bounded pending task, idempotent per item, null for missing',
      async run() {
        const x = setup(); try {
          await x.q.drain(); const rt = new MissionRuntime({ clock: () => 5000 }); const missing = x.q.dispatchConflictTask({ runtime: rt, itemId: 'missing' }); const first = x.q.dispatchConflictTask({ runtime: rt, itemId: 'two' }); const second = x.q.dispatchConflictTask({ runtime: rt, itemId: 'two' }); const m = rt.getMission('conflict-two'); const s = rt.getState('conflict-two')
          const pass = missing === null && first.created === true && first.missionId === 'conflict-two' && first.taskId === 'conflict-task:two' && first.descriptor?.escalationId === 'esc:two' && second.created === false && rt.listMissions().length === 1 && m?.status === 'draft' && m?.createdBy === 'merge-queue' && s.tasks.length === 1 && s.tasks[0].id === 'conflict-task:two' && s.tasks[0].status === 'pending' && s.tasks[0].maxAttempts === 2
          return { pass, baseline: 'conflict task descriptor never reaches durable mission state', cairnline: `mission=${first.missionId}; created=${first.created}; repeatCreated=${second.created}; status=${m?.status}; task=${s.tasks[0]?.id}:${s.tasks[0]?.status}; missing=${missing}` } } finally { x.cleanup() }
      },
    },
    {
      id: 'dispatch-conflict-task-cleared-after-resolve',
      title: 'After resolver merges, conflictTaskFor and dispatchConflictTask return null and no mission is created',
      async run() {
        const x = setup(); try {
          await x.q.drain(); const rt = new MissionRuntime({ clock: () => 5000 }); await x.q.drain({ resolve: async ({ worktreePath }) => { fs.writeFileSync(path.join(worktreePath, 'line.txt'), 'line=resolved\n') } })
          const pass = x.q.conflictTaskFor('two') === null && x.q.dispatchConflictTask({ runtime: rt, itemId: 'two' }) === null && rt.listMissions().length === 0
          return { pass, baseline: 'resolved conflict still spawns duplicate draft missions', cairnline: `taskFor=${x.q.conflictTaskFor('two')}; dispatch=${x.q.dispatchConflictTask({ runtime: rt, itemId: 'two' })}; missions=${rt.listMissions().length}` } } finally { x.cleanup() }
      },
    },
  ],
}
