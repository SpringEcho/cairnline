// SPDX-License-Identifier: MIT
// ADR-0062: drive dispatched conflict mission to completion + HITL outbox.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { spawnSync } from 'node:child_process'
import { MissionRuntime } from '../src/mission/runtime.js'
import { WorktreeManager, MergeQueue } from '../src/mission/worktree.js'
import { FunctionWorkerAdapter, FunctionEvaluator } from '../src/mission/driver.js'
import { JsonlOutbox, HttpNotifier } from '../src/mission/notifier.js'
const gitRun = (cwd, args) => { const r = spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@local', ...args], { cwd, encoding: 'utf8', windowsHide: true }); if (r.status !== 0) throw new Error(r.stderr || r.stdout); return r.stdout.trim() }
function setup(t) {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'cairnline-cm-repo-')); const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cairnline-cm-root-')); t.after(() => { try { fs.rmSync(repo, { recursive: true, force: true }) } catch {} try { fs.rmSync(root, { recursive: true, force: true }) } catch {} })
  gitRun(repo, ['init', '-b', 'main']); fs.writeFileSync(path.join(repo, 'line.txt'), 'base\n'); gitRun(repo, ['add', '-A']); gitRun(repo, ['commit', '-m', 'init']); const m = new WorktreeManager({ repoDir: repo, worktreeDir: path.join(root, 'workers') })
  const w1 = m.create({ attemptId: 'c1', baseRef: 'main' }); const w2 = m.create({ attemptId: 'c2', baseRef: 'main' }); fs.writeFileSync(path.join(w1.path, 'line.txt'), 'one\n'); const c1 = m.commitWorktree(w1.path, 'one'); fs.writeFileSync(path.join(w2.path, 'line.txt'), 'two\n'); const c2 = m.commitWorktree(w2.path, 'two')
  const outbox = new JsonlOutbox({ file: path.join(root, 'outbox.jsonl') }); const q = new MergeQueue({ repoDir: repo, targetBranch: 'cairnline/integration', baseRef: 'main', worktreeDir: path.join(root, 'integration'), queueFile: path.join(root, 'queue.json'), notifier: outbox }); q.enqueue({ id: 'one', ref: c1.branch }); q.enqueue({ id: 'two', ref: c2.branch }); return { q, outbox }
}
test('driveConflictMission completes MissionRuntime task, updates conflictMission and emits HITL notifications without auto-resolving escalation', async (t) => {
  const { q, outbox } = setup(t); await q.drain(); const rt = new MissionRuntime({ clock: () => 1000 }); const d = q.dispatchConflictTask({ runtime: rt, itemId: 'two', autoStart: true }); assert.equal(d.started, true)
  let seen = null; const worker = new FunctionWorkerAdapter({ id: 'conflict-worker', run: async (input) => { seen = input; return { output: { resolvedFiles: ['line.txt'] } } } }); const evaluator = new FunctionEvaluator({ id: 'ev', evaluate: async () => ({ verdict: 'pass', evidence: [{ hash: 'sha256:conflict' }], reason: 'ok' }) })
  let completedEvent = null; q.onConflictMissionCompleted = (e) => { completedEvent = e }
  const r = await q.driveConflictMission({ runtime: rt, itemId: 'two', worker, evaluator }); assert.equal(r.status, 'completed'); assert.equal(seen.task.id, 'conflict-task:two'); assert.equal(rt.getMission('conflict-two').status, 'completed'); assert.equal(r.conflictMission.state, 'completed'); assert.equal(r.conflictMission.missionCompleted, true); assert.equal(r.conflictMission.escalationResolved, false)
  assert.equal(q.escalationsList()[0].status, 'open'); assert.equal(completedEvent.type, 'conflict_mission.completed'); assert.equal(completedEvent.itemId, 'two')
  const events = outbox.list(); assert.ok(events.some((e) => e.type === 'escalation.open' && e.itemId === 'two')); assert.ok(events.some((e) => e.type === 'conflict_mission.completed' && e.missionId === 'conflict-two'))
  const reopened = new MergeQueue({ repoDir: q.repoDir, targetBranch: q.targetBranch, baseRef: q.baseRef, worktreeDir: q.worktreeDir, queueFile: q.queueFile }); assert.equal(reopened.conflictMissionFor('two').state, 'completed'); assert.equal(reopened.conflictMissionFor('two').missionCompleted, true)
})
test('HttpNotifier posts JSON event to webhook and rejects non-2xx; drive returns null without dispatch', async (t) => {
  let received = null; const server = http.createServer(async (req, res) => { let b = ''; for await (const c of req) b += c; received = JSON.parse(b); res.writeHead(204); res.end() }); await new Promise((r) => server.listen(0, '127.0.0.1', r)); t.after(() => server.close())
  const url = `http://127.0.0.1:${server.address().port}/hook`; const n = new HttpNotifier({ url, token: 'tkn' }); const r = await n.notify({ type: 'escalation.open', itemId: 'x' }); assert.equal(r.ok, true); assert.equal(received.type, 'escalation.open'); assert.equal(received.itemId, 'x')
  const bad = new HttpNotifier({ url, fetchImpl: async () => ({ ok: false, status: 503 }) }); await assert.rejects(() => bad.notify({ type: 'x' }), (e) => e.code === 'NOTIFY_FAILED')
  const rt = new MissionRuntime({ clock: () => 1 }); const q = new MergeQueue({ repoDir: os.tmpdir(), worktreeDir: os.tmpdir(), queueFile: null }); assert.equal(await q.driveConflictMission({ runtime: rt, itemId: 'missing', worker: { run: async () => ({}) }, evaluator: { evaluate: async () => ({ verdict: 'pass' }) } }), null)
})
