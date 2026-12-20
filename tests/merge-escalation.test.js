// SPDX-License-Identifier: MIT
// M3 conflict escalation/HITL record tests (ADR-0042).
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { WorktreeManager, MergeQueue } from '../src/mission/worktree.js'
const gitRun = (cwd, args) => { const r = spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@local', ...args], { cwd, encoding: 'utf8', windowsHide: true }); if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr || r.stdout}`); return r.stdout.trim() }
const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), `cairnline-esc-${prefix}-`))
const rm = (d) => { try { fs.rmSync(d, { recursive: true, force: true }) } catch {} }
function conflictSetup(prefix) {
  const repo = tmp(prefix + '-repo'); gitRun(repo, ['init', '-b', 'main']); fs.writeFileSync(path.join(repo, 'line.txt'), 'line=base\n'); gitRun(repo, ['add', '-A']); gitRun(repo, ['commit', '-m', 'init']); const root = tmp(prefix + '-root'); const m = new WorktreeManager({ repoDir: repo, worktreeDir: path.join(root, 'workers') })
  const w1 = m.create({ attemptId: 'c1', baseRef: 'main' }); const w2 = m.create({ attemptId: 'c2', baseRef: 'main' }); fs.writeFileSync(path.join(w1.path, 'line.txt'), 'line=one\n'); const c1 = m.commitWorktree(w1.path, 'one'); fs.writeFileSync(path.join(w2.path, 'line.txt'), 'line=two\n'); const c2 = m.commitWorktree(w2.path, 'two')
  const opts = { repoDir: repo, targetBranch: 'cairnline/integration', baseRef: 'main', worktreeDir: path.join(root, 'integration'), queueFile: path.join(root, 'queue.json') }; const q = new MergeQueue(opts); q.enqueue({ id: 'one', ref: c1.branch, taskId: 't1' }); q.enqueue({ id: 'two', ref: c2.branch, taskId: 't2' }); return { q, opts, cleanup: () => { rm(repo); rm(root) } }
}

test('unresolved conflict opens an HITL escalation with item/files and persists across reopen', async (t) => {
  const x = conflictSetup('open'); t.after(x.cleanup)
  const first = await x.q.drain(); assert.equal(first.results.at(-1).status, 'conflict')
  const esc = x.q.escalationsList(); assert.equal(esc.length, 1); assert.equal(esc[0].id, 'esc:two'); assert.equal(esc[0].status, 'open'); assert.deepEqual(esc[0].conflicts, ['line.txt']); assert.equal(esc[0].taskId, 't2')
  const reopened = new MergeQueue(x.opts); assert.equal(reopened.escalationsList().length, 1); assert.equal(reopened.escalationsList()[0].status, 'open'); assert.equal(reopened.status().escalations[0].itemId, 'two')
})

test('resolver-completed conflict marks the escalation resolved with resolver/resolvedAt', async (t) => {
  const x = conflictSetup('resolved'); t.after(x.cleanup)
  await x.q.drain(); const retried = await x.q.drain({ resolve: async ({ worktreePath }) => { fs.writeFileSync(path.join(worktreePath, 'line.txt'), 'line=resolved\n') } }); assert.equal(retried.results[0].status, 'merged')
  const esc = x.q.escalationsList()[0]; assert.equal(esc.status, 'resolved'); assert.equal(esc.resolvedBy, 'resolver'); assert.ok(Number.isFinite(esc.resolvedAt)); assert.equal(new MergeQueue(x.opts).escalationsList()[0].status, 'resolved')
})

test('manual resolveEscalation records human resolver/note and clean merges create no escalation', async (t) => {
  const x = conflictSetup('manual'); t.after(x.cleanup); await x.q.drain()
  const resolved = x.q.resolveEscalation('two', { resolvedBy: 'alice', note: 'kept both lines', at: 12345 }); assert.equal(resolved.status, 'resolved'); assert.equal(resolved.resolvedBy, 'alice'); assert.equal(resolved.note, 'kept both lines'); assert.equal(resolved.resolvedAt, 12345); assert.equal(x.q.resolveEscalation('two'), null)
  const y = conflictSetup('clean'); t.after(y.cleanup)
  // One non-conflicting item merges cleanly and creates no escalation.
  const ref = y.q.queue[0].ref; const cleanOpts = { ...y.opts }; delete cleanOpts.queueFile; const q = new MergeQueue(cleanOpts); q.enqueue({ id: 'only', ref })
  const d = await q.drain(); assert.equal(d.integratedCount, 1); assert.equal(q.escalationsList().length, 0)
})

test('resolveEscalation participates in queueFile lock and throws QUEUE_LOCKED when another writer holds it', async (t) => {
  const x = conflictSetup('lock'); t.after(x.cleanup); await x.q.drain()
  const lock = x.q.lockPath; fs.mkdirSync(lock, { recursive: true });
  x.q.lockTimeoutMs = 40
  assert.throws(() => x.q.resolveEscalation('two', { resolvedBy: 'alice', note: 'x' }), (e) => e.code === 'QUEUE_LOCKED')
  assert.equal(x.q.escalationsList()[0].status, 'open')
  fs.rmSync(lock, { recursive: true, force: true })
  const resolved = x.q.resolveEscalation('two', { resolvedBy: 'alice', note: 'after lock release' }); assert.equal(resolved.status, 'resolved')
})
