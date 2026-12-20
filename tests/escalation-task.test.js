// SPDX-License-Identifier: MIT
// ADR-0043: escalation notifier + conflict-resolution task descriptor tests.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { WorktreeManager, MergeQueue } from '../src/mission/worktree.js'
const gitRun = (cwd, args) => { const r = spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@local', ...args], { cwd, encoding: 'utf8', windowsHide: true }); if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr || r.stdout}`); return r.stdout.trim() }
const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), `cairnline-ctask-${prefix}-`))
const rm = (d) => { try { fs.rmSync(d, { recursive: true, force: true }) } catch {} }
function setup(t) {
  const repo = tmp('repo'); const root = tmp('root'); t.after(() => { rm(repo); rm(root) }); gitRun(repo, ['init', '-b', 'main']); fs.writeFileSync(path.join(repo, 'line.txt'), 'base\n'); gitRun(repo, ['add', '-A']); gitRun(repo, ['commit', '-m', 'init']); const m = new WorktreeManager({ repoDir: repo, worktreeDir: path.join(root, 'workers') })
  const w1 = m.create({ attemptId: 'c1', baseRef: 'main' }); const w2 = m.create({ attemptId: 'c2', baseRef: 'main' }); fs.writeFileSync(path.join(w1.path, 'line.txt'), 'one\n'); const c1 = m.commitWorktree(w1.path, 'one'); fs.writeFileSync(path.join(w2.path, 'line.txt'), 'two\n'); const c2 = m.commitWorktree(w2.path, 'two'); return { repo, root, c1, c2 }
}

test('onEscalation notifies once per open escalation and conflictTaskFor returns bounded descriptor', async (t) => {
  const { repo, root, c1, c2 } = setup(t); const notified = []
  const q = new MergeQueue({ repoDir: repo, targetBranch: 'cairnline/integration', baseRef: 'main', worktreeDir: path.join(root, 'integration'), queueFile: path.join(root, 'queue.json'), onEscalation: (e) => notified.push(e) })
  q.enqueue({ id: 'one', ref: c1.branch }); q.enqueue({ id: 'two', ref: c2.branch, taskId: 't2', attemptId: 'att2' })
  await q.drain(); assert.equal(notified.length, 1); assert.equal(notified[0].id, 'esc:two'); assert.deepEqual(notified[0].conflicts, ['line.txt'])
  const task = q.conflictTaskFor('two'); assert.equal(task.id, 'conflict-task:two'); assert.equal(task.kind, 'conflict-resolution'); assert.deepEqual(task.conflicts, ['line.txt']); assert.equal(task.ref, c2.branch); assert.equal(task.taskId, 't2'); assert.equal(task.attemptId, 'att2'); assert.equal(task.maxAttempts, 2); assert.deepEqual(task.allowedActions, ['read', 'edit', 'test']); assert.equal(task.escalationId, 'esc:two')
  await q.drain(); assert.equal(notified.length, 1, 'reused open escalation is not re-notified')
  assert.equal(q.conflictTaskFor('missing'), null)
})

test('conflictTaskFor returns null after resolver completes merge; throwing notifier does not break conflict handling', async (t) => {
  const { repo, root, c1, c2 } = setup(t); let calls = 0
  const q = new MergeQueue({ repoDir: repo, targetBranch: 'cairnline/integration', baseRef: 'main', worktreeDir: path.join(root, 'integration'), queueFile: path.join(root, 'queue.json'), onEscalation: () => { calls++; throw new Error('notify down') } })
  q.enqueue({ id: 'one', ref: c1.branch }); q.enqueue({ id: 'two', ref: c2.branch })
  const first = await q.drain(); assert.equal(first.results.at(-1).status, 'conflict'); assert.equal(calls, 1); assert.ok(q.conflictTaskFor('two'))
  const retried = await q.drain({ resolve: async ({ worktreePath }) => { fs.writeFileSync(path.join(worktreePath, 'line.txt'), 'line=resolved\n') } }); assert.equal(retried.results[0].status, 'merged'); assert.equal(q.conflictTaskFor('two'), null)
})
