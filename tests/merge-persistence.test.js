// SPDX-License-Identifier: MIT
// M3 durable MergeQueue + parallel driver auto-enqueue tests (ADR-0034).
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { WorktreeManager, MergeQueue } from '../src/mission/worktree.js'
import { MissionRuntime } from '../src/mission/runtime.js'
import { MissionDriver, FunctionWorkerAdapter, FunctionEvaluator } from '../src/mission/driver.js'
const gitRun = (cwd, args) => { const r = spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@local', ...args], { cwd, encoding: 'utf8', windowsHide: true }); if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr || r.stdout}`); return r.stdout.trim() }
const readNorm = (p) => fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n')
function tmp(t, prefix) { const dir = fs.mkdtempSync(path.join(os.tmpdir(), `cairnline-${prefix}-`)); t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }) } catch {} }); return dir }
function initRepo(t, prefix, files = { 'a.txt': 'base\n' }) { const repo = tmp(t, prefix); gitRun(repo, ['init', '-b', 'main']); for (const [n, c] of Object.entries(files)) fs.writeFileSync(path.join(repo, n), c); gitRun(repo, ['add', '-A']); gitRun(repo, ['commit', '-m', 'init']); return repo }

test('MergeQueue persists queue/integrated/history and resumes pending items after reopen', async (t) => {
  const repo = initRepo(t, 'mp-clean'); const root = tmp(t, 'mp-clean-root'); const m = new WorktreeManager({ repoDir: repo, worktreeDir: path.join(root, 'workers') })
  const w1 = m.create({ attemptId: 'p1', baseRef: 'main' }); const w2 = m.create({ attemptId: 'p2', baseRef: 'main' })
  fs.writeFileSync(path.join(w1.path, 'one.txt'), 'one\n'); const c1 = m.commitWorktree(w1.path, 'one'); fs.writeFileSync(path.join(w2.path, 'two.txt'), 'two\n'); const c2 = m.commitWorktree(w2.path, 'two')
  const queueFile = path.join(root, 'queue.json'); const opts = { repoDir: repo, targetBranch: 'cairnline/integration', baseRef: 'main', worktreeDir: path.join(root, 'integration'), queueFile }
  const q = new MergeQueue(opts); q.enqueue({ id: 'one', ref: c1.branch }); q.enqueue({ id: 'two', ref: c2.branch })
  assert.ok(fs.existsSync(queueFile), 'enqueue persists immediately')
  const first = await q.processNext(); assert.equal(first.status, 'merged')
  const reopened = new MergeQueue(opts)
  assert.deepEqual(reopened.status().queue.map((x) => x.id), ['two']); assert.equal(reopened.status().integrated.length, 1); assert.equal(reopened.status().history.length, 1)
  const second = await reopened.processNext(); assert.equal(second.status, 'merged'); assert.equal(reopened.status().queue.length, 0)
  const again = new MergeQueue(opts); assert.equal(again.status().integrated.length, 2); assert.equal(again.status().pending, undefined); assert.equal(again.status().queue.length, 0)
  assert.equal(readNorm(path.join(reopened.integrationPath, 'one.txt')), 'one\n'); assert.equal(readNorm(path.join(reopened.integrationPath, 'two.txt')), 'two\n')
})

test('conflicted queue item survives reopen at queue head and resolves after restart', async (t) => {
  const repo = initRepo(t, 'mp-conflict', { 'line.txt': 'line=base\n' }); const root = tmp(t, 'mp-conflict-root'); const m = new WorktreeManager({ repoDir: repo, worktreeDir: path.join(root, 'workers') })
  const w1 = m.create({ attemptId: 'c1', baseRef: 'main' }); const w2 = m.create({ attemptId: 'c2', baseRef: 'main' })
  fs.writeFileSync(path.join(w1.path, 'line.txt'), 'line=one\n'); const c1 = m.commitWorktree(w1.path, 'one'); fs.writeFileSync(path.join(w2.path, 'line.txt'), 'line=two\n'); const c2 = m.commitWorktree(w2.path, 'two')
  const queueFile = path.join(root, 'queue.json'); const opts = { repoDir: repo, targetBranch: 'cairnline/integration', baseRef: 'main', worktreeDir: path.join(root, 'integration'), queueFile }
  const q = new MergeQueue(opts); q.enqueue({ id: 'one', ref: c1.branch }); q.enqueue({ id: 'two', ref: c2.branch })
  const first = await q.drain(); assert.equal(first.integratedCount, 1); assert.equal(first.pending, 1); assert.equal(first.results.at(-1).status, 'conflict')
  const reopened = new MergeQueue(opts); assert.equal(reopened.status().queue[0].id, 'two', 'conflicting item persisted at head'); assert.equal(reopened.status().history.at(-1).status, 'conflict')
  const retried = await reopened.drain({ resolve: async ({ worktreePath }) => { fs.writeFileSync(path.join(worktreePath, 'line.txt'), 'line=resolved\n') } })
  assert.equal(retried.integratedCount, 1); assert.equal(retried.pending, 0); assert.equal(retried.results[0].status, 'merged')
  assert.equal(readNorm(path.join(reopened.integrationPath, 'line.txt')), 'line=resolved\n')
  const final = new MergeQueue(opts); assert.equal(final.status().integrated.length, 2); assert.equal(final.status().queue.length, 0)
})

test('runParallel auto-enqueues passing worker branch/commit outputs into MergeQueue and drains after pipelines finish', async (t) => {
  const repo = initRepo(t, 'mp-auto'); const root = tmp(t, 'mp-auto-root'); const m = new WorktreeManager({ repoDir: repo, worktreeDir: path.join(root, 'workers') })
  const q = new MergeQueue({ repoDir: repo, targetBranch: 'cairnline/integration', baseRef: 'main', worktreeDir: path.join(root, 'integration'), queueFile: path.join(root, 'queue.json') })
  const rt = new MissionRuntime({ clock: () => 1_000_000 }); rt.createMission({ id: 'm', goal: 'auto merge' }); rt.acceptPlan('m', { tasks: [{ id: 'a', goal: 'a', maxAttempts: 2 }, { id: 'b', goal: 'b', maxAttempts: 2 }] })
  rt.armMission('m', { expectedRevision: rt.getMission('m').revision }); rt.startMission('m', { expectedRevision: rt.getMission('m').revision })
  const worker = new FunctionWorkerAdapter({ id: 'w', sessionId: ({ task }) => `s-${task.id}`, run: async ({ task, attempt }) => { const wt = m.create({ taskId: task.id, attemptId: attempt.id, baseRef: 'main' }); fs.writeFileSync(path.join(wt.path, `${task.id}.txt`), `auto ${task.id}\n`); const c = m.commitWorktree(wt.path, `auto ${task.id}`); return { output: { branch: c.branch, commit: c.commit } } } })
  const evaluator = new FunctionEvaluator({ id: 'ev', evaluate: async ({ attempt }) => ({ verdict: 'pass', evidence: [{ hash: `sha256:${attempt.id}` }] }) })
  const result = await new MissionDriver({ runtime: rt }).runParallel('m', { worker, evaluator, concurrency: 2, mergeQueue: q })
  assert.equal(result.status, 'completed'); assert.equal(result.mergeResults.length, 2); assert.ok(result.mergeResults.every((r) => r.status === 'merged')); assert.equal(result.mergePending, 0)
  assert.equal(q.status().integrated.length, 2); assert.equal(q.status().queue.length, 0)
  assert.equal(readNorm(path.join(q.integrationPath, 'a.txt')), 'auto a\n'); assert.equal(readNorm(path.join(q.integrationPath, 'b.txt')), 'auto b\n')
  assert.equal(fs.existsSync(path.join(repo, 'a.txt')) && readNorm(path.join(repo, 'a.txt')) === 'base\n', true)
  assert.equal(fs.existsSync(path.join(repo, 'b.txt')), false)
  assert.equal(new MergeQueue({ repoDir: repo, targetBranch: 'cairnline/integration', baseRef: 'main', worktreeDir: path.join(root, 'integration'), queueFile: path.join(root, 'queue.json') }).status().integrated.length, 2)
})
