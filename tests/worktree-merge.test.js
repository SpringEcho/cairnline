// SPDX-License-Identifier: MIT
// M3 worktree isolation + merge queue tests (ADR-0033).
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { WorktreeManager, MergeQueue } from '../src/mission/worktree.js'
import { MissionRuntime } from '../src/mission/runtime.js'
import { MissionDriver, FunctionWorkerAdapter, FunctionEvaluator } from '../src/mission/driver.js'

const readNorm = (p) => fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n')
const gitRun = (cwd, args) => { const r = spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@local', ...args], { cwd, encoding: 'utf8', windowsHide: true }); if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr || r.stdout}`); return r.stdout.trim() }
function tmp(t, prefix) { const dir = fs.mkdtempSync(path.join(os.tmpdir(), `cairnline-${prefix}-`)); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir }
function initRepo(t, prefix, files = { 'a.txt': 'base\n' }) {
  const repo = tmp(t, prefix); gitRun(repo, ['init', '-b', 'main'])
  for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(repo, name), content)
  gitRun(repo, ['add', '-A']); gitRun(repo, ['commit', '-m', 'init']); return repo
}

test('WorktreeManager creates independent worktree/branches per attempt, commits together, and removes cleanly', (t) => {
  const repo = initRepo(t, 'wt-repo'); const wtRoot = tmp(t, 'wt-root'); const manager = new WorktreeManager({ repoDir: repo, worktreeDir: wtRoot })
  assert.equal(manager.isGitRepo(), true)
  const a = manager.create({ taskId: 'task-a', attemptId: 'att-a' }); const b = manager.create({ taskId: 'task-b', attemptId: 'att-b' })
  assert.notEqual(a.path, b.path); assert.equal(fs.existsSync(path.join(a.path, 'a.txt')), true); assert.equal(fs.existsSync(path.join(b.path, 'a.txt')), true)
  fs.writeFileSync(path.join(a.path, 'a.txt'), 'from-a\n'); fs.writeFileSync(path.join(b.path, 'b.txt'), 'from-b\n')
  const ca = manager.commitWorktree(a.path, 'task a'); const cb = manager.commitWorktree(b.path, 'task b')
  assert.equal(ca.changed, true); assert.equal(cb.changed, true); assert.notEqual(ca.commit, cb.commit); assert.equal(ca.branch, a.branch); assert.equal(cb.branch, b.branch)
  assert.equal(fs.readFileSync(path.join(repo, 'a.txt'), 'utf8'), 'base\n', 'primary worktree unchanged')
  assert.equal(fs.existsSync(path.join(repo, 'b.txt')), false)
  assert.equal(manager.commitWorktree(a.path, 'no changes').changed, false)
  const listed = manager.list(); assert.ok(listed.length >= 3); assert.ok(listed.some((w) => w.branch === a.branch)); assert.ok(listed.some((w) => w.branch === b.branch))
  assert.equal(manager.remove(b.path), true); assert.equal(fs.existsSync(b.path), false)
})

test('parallel driver workers each execute and commit in their own worktree/branch, leaving the primary worktree untouched', async (t) => {
  const repo = initRepo(t, 'wt-parallel'); const wtRoot = tmp(t, 'wt-parallel-root'); const manager = new WorktreeManager({ repoDir: repo, worktreeDir: wtRoot })
  const rt = new MissionRuntime({ clock: () => 1_000_000 }); rt.createMission({ id: 'm', goal: 'parallel worktrees' })
  rt.acceptPlan('m', { tasks: [{ id: 'a', goal: 'a', maxAttempts: 2 }, { id: 'b', goal: 'b', maxAttempts: 2 }] })
  rt.armMission('m', { expectedRevision: rt.getMission('m').revision }); rt.startMission('m', { expectedRevision: rt.getMission('m').revision })
  const commits = []
  const worker = new FunctionWorkerAdapter({ id: 'w', sessionId: ({ task }) => `s-${task.id}`, run: async ({ task, attempt }) => {
    const wt = manager.create({ taskId: task.id, attemptId: attempt.id })
    fs.writeFileSync(path.join(wt.path, `task-${task.id}.txt`), `done by ${task.id}\n`)
    const c = manager.commitWorktree(wt.path, `complete ${task.id}`); commits.push({ taskId: task.id, ...c })
    return { output: { branch: c.branch, commit: c.commit } }
  } })
  const evaluator = new FunctionEvaluator({ id: 'ev', evaluate: async ({ attempt }) => ({ verdict: 'pass', evidence: [{ hash: `sha256:${attempt.id}` }] }) })
  const result = await new MissionDriver({ runtime: rt }).runParallel('m', { worker, evaluator, concurrency: 2 })
  assert.equal(result.status, 'completed'); assert.equal(result.maxConcurrent, 2); assert.equal(commits.length, 2); assert.equal(new Set(commits.map((c) => c.branch)).size, 2); assert.equal(new Set(commits.map((c) => c.commit)).size, 2)
  for (const c of commits) { assert.equal(c.changed, true); assert.equal(fs.existsSync(path.join(repo, `task-${c.taskId}.txt`)), false) }
  const branches = manager.list().map((w) => w.branch); assert.ok(branches.includes(commits[0].branch)); assert.ok(branches.includes(commits[1].branch))
})

test('MergeQueue integrates multiple branch commits serially into an integration branch', async (t) => {
  const repo = initRepo(t, 'mq-clean'); const wtRoot = tmp(t, 'mq-clean-root'); const manager = new WorktreeManager({ repoDir: repo, worktreeDir: path.join(wtRoot, 'workers') })
  const w1 = manager.create({ attemptId: 'clean-1', baseRef: 'main' }); const w2 = manager.create({ attemptId: 'clean-2', baseRef: 'main' })
  fs.writeFileSync(path.join(w1.path, 'one.txt'), 'one\n'); const c1 = manager.commitWorktree(w1.path, 'one')
  fs.writeFileSync(path.join(w2.path, 'two.txt'), 'two\n'); const c2 = manager.commitWorktree(w2.path, 'two')
  const queue = new MergeQueue({ repoDir: repo, targetBranch: 'cairnline/integration', baseRef: 'main', worktreeDir: path.join(wtRoot, 'integration') })
  queue.enqueue({ id: 'one', ref: c1.branch, taskId: 't1' }); queue.enqueue({ id: 'two', ref: c2.branch, taskId: 't2' })
  const drained = await queue.drain()
  assert.equal(drained.integratedCount, 2); assert.equal(drained.pending, 0); assert.ok(drained.results.every((r) => r.status === 'merged' && r.mergeCommit))
  assert.equal(readNorm(path.join(queue.integrationPath, 'one.txt')), 'one\n')
  assert.equal(readNorm(path.join(queue.integrationPath, 'two.txt')), 'two\n')
  assert.equal(queue.status().integrated.length, 2); assert.equal(gitRun(repo, ['rev-parse', 'refs/heads/cairnline/integration']).length, 40)
  assert.equal(fs.readFileSync(path.join(repo, 'a.txt'), 'utf8'), 'base\n', 'primary worktree still on its own branch')
})

test('MergeQueue reports a conflict cleanly and a resolver can complete the merge commit in order', async (t) => {
  const repo = initRepo(t, 'mq-conflict', { 'line.txt': 'line=base\n' }); const wtRoot = tmp(t, 'mq-conflict-root'); const manager = new WorktreeManager({ repoDir: repo, worktreeDir: path.join(wtRoot, 'workers') })
  const w1 = manager.create({ attemptId: 'conf-1', baseRef: 'main' }); const w2 = manager.create({ attemptId: 'conf-2', baseRef: 'main' })
  fs.writeFileSync(path.join(w1.path, 'line.txt'), 'line=one\n'); const c1 = manager.commitWorktree(w1.path, 'one')
  fs.writeFileSync(path.join(w2.path, 'line.txt'), 'line=two\n'); const c2 = manager.commitWorktree(w2.path, 'two')
  const queue = new MergeQueue({ repoDir: repo, targetBranch: 'cairnline/integration', baseRef: 'main', worktreeDir: path.join(wtRoot, 'integration') })
  queue.enqueue({ id: 'one', ref: c1.branch }); queue.enqueue({ id: 'two', ref: c2.branch })
  const first = await queue.drain()
  assert.equal(first.integratedCount, 1); assert.equal(first.pending, 1); assert.equal(first.results.at(-1).status, 'conflict'); assert.deepEqual(first.results.at(-1).conflicts, ['line.txt'])
  assert.equal(fs.existsSync(path.join(queue.integrationPath, '.git', 'MERGE_HEAD')), false, 'unresolved merge was aborted cleanly')
  assert.equal(readNorm(path.join(queue.integrationPath, 'line.txt')), 'line=one\n')
  const retried = await queue.drain({ resolve: async ({ worktreePath, conflicts }) => { assert.deepEqual(conflicts, ['line.txt']); fs.writeFileSync(path.join(worktreePath, 'line.txt'), 'line=resolved\n') } })
  assert.equal(retried.integratedCount, 1); assert.equal(retried.pending, 0); assert.equal(retried.results[0].status, 'merged'); assert.deepEqual(retried.results[0].resolvedConflicts, ['line.txt'])
  assert.equal(readNorm(path.join(queue.integrationPath, 'line.txt')), 'line=resolved\n')
  assert.equal(queue.status().integrated.length, 2); assert.equal(fs.existsSync(path.join(queue.integrationPath, '.git', 'MERGE_HEAD')), false)
  assert.equal(fs.readFileSync(path.join(repo, 'line.txt'), 'utf8'), 'line=base\n')
})

test('WorktreeManager.remove refuses paths outside its worktreeDir (never wipes primary repo or outside dirs)', (t) => {
  const repo = initRepo(t, 'wt-guard'); const wtRoot = tmp(t, 'wt-guard-root'); const outside = tmp(t, 'wt-guard-outside'); fs.writeFileSync(path.join(outside, 'keep.txt'), 'keep\n')
  const manager = new WorktreeManager({ repoDir: repo, worktreeDir: wtRoot })
  const wt = manager.create({ taskId: 'guard', attemptId: 'att-guard' })
  assert.equal(manager.remove(repo), false); assert.equal(fs.existsSync(path.join(repo, 'a.txt')), true, 'primary repo untouched')
  assert.equal(manager.remove(wtRoot), false); assert.equal(fs.existsSync(wtRoot), true, 'worktree root itself untouched')
  assert.equal(manager.remove(outside), false); assert.equal(fs.existsSync(path.join(outside, 'keep.txt')), true, 'outside dir untouched')
  assert.equal(manager.remove(path.join(wtRoot, '..', path.basename(outside))), false)
  assert.equal(manager.remove(wt.path), true); assert.equal(fs.existsSync(wt.path), false, 'legitimate worktree still removable')
})

test('WorktreeManager.deleteBranch is restricted to cairnline/bon-* and rejects invalid names', (t) => {
  const repo = initRepo(t, 'wt-branch-guard'); const wtRoot = tmp(t, 'wt-branch-root'); const manager = new WorktreeManager({ repoDir: repo, worktreeDir: wtRoot })
  gitRun(repo, ['branch', 'cairnline/bon-candidate']); gitRun(repo, ['branch', 'cairnline/wt-other'])
  assert.equal(manager.deleteBranch('main'), false); assert.equal(manager.deleteBranch('cairnline/wt-other'), false)
  assert.equal(manager.deleteBranch('cairnline/bon-../x'), false); assert.equal(manager.deleteBranch('cairnline/bon-'), false)
  assert.ok(gitRun(repo, ['branch', '--list', 'main']).includes('main'))
  assert.ok(gitRun(repo, ['branch', '--list', 'cairnline/wt-other']).includes('cairnline/wt-other'))
  assert.equal(manager.deleteBranch('cairnline/bon-candidate'), true)
  assert.equal(gitRun(repo, ['branch', '--list', 'cairnline/bon-*']), '')
})
