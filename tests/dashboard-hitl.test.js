// SPDX-License-Identifier: MIT
// ADR-0053: dashboard HITL escalation view + resolve endpoint tests.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { MissionRuntime } from '../src/mission/runtime.js'
import { WorktreeManager, MergeQueue } from '../src/mission/worktree.js'
import { buildDashboardState, renderDashboardHtml, createDashboardServer } from '../src/ui/dashboard.js'
const gitRun = (cwd, args) => { const r = spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@local', ...args], { cwd, encoding: 'utf8', windowsHide: true }); if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr || r.stdout}`); return r.stdout.trim() }
function setup(t) {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'cairnline-hitl-repo-')); const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cairnline-hitl-root-')); t.after(() => { try { fs.rmSync(repo, { recursive: true, force: true }) } catch {} try { fs.rmSync(root, { recursive: true, force: true }) } catch {} })
  gitRun(repo, ['init', '-b', 'main']); fs.writeFileSync(path.join(repo, 'line.txt'), 'base\n'); gitRun(repo, ['add', '-A']); gitRun(repo, ['commit', '-m', 'init']); const m = new WorktreeManager({ repoDir: repo, worktreeDir: path.join(root, 'workers') })
  const w1 = m.create({ attemptId: 'c1', baseRef: 'main' }); const w2 = m.create({ attemptId: 'c2', baseRef: 'main' }); fs.writeFileSync(path.join(w1.path, 'line.txt'), 'one\n'); const c1 = m.commitWorktree(w1.path, 'one'); fs.writeFileSync(path.join(w2.path, 'line.txt'), 'two\n'); const c2 = m.commitWorktree(w2.path, 'two')
  const q = new MergeQueue({ repoDir: repo, targetBranch: 'cairnline/integration', baseRef: 'main', worktreeDir: path.join(root, 'integration'), queueFile: path.join(root, 'queue.json') }); q.enqueue({ id: 'one', ref: c1.branch }); q.enqueue({ id: 'two', ref: c2.branch }); return q
}

test('dashboard state and HTML include open escalations with resolve form', async (t) => {
  const q = setup(t); await q.drain(); const rt = new MissionRuntime({ clock: () => 1000 }); const state = buildDashboardState({ runtime: rt, mergeQueue: q, now: 2000 })
  assert.equal(state.escalations.length, 1); assert.equal(state.escalations[0].id, 'esc:two'); assert.equal(state.escalations[0].status, 'open')
  const html = renderDashboardHtml(state); assert.ok(html.includes('HITL conflict escalations')); assert.ok(html.includes('line.txt')); assert.ok(html.includes('action="/api/escalations/two/resolve"')); assert.ok(html.includes('value="human"'))
})

test('POST resolve endpoint records human resolution and redirects; unknown item 404; unattached queue 404', async (t) => {
  const q = setup(t); await q.drain(); const rt = new MissionRuntime({ clock: () => 1000 }); const dashboard = await createDashboardServer({ runtime: rt, mergeQueue: q, port: 0, token: 'test-token' })
  try {
    const missingToken = await fetch(`${dashboard.url}/api/escalations/two/resolve`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'resolvedBy=alice&note=kept+both', redirect: 'manual' }); assert.equal(missingToken.status, 403); assert.equal(q.escalationsList()[0].status, 'open')
    const badOrigin = await fetch(`${dashboard.url}/api/escalations/two/resolve`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'http://evil.example' }, body: 'resolvedBy=alice&note=kept+both&token=test-token', redirect: 'manual' }); assert.equal(badOrigin.status, 403); assert.equal(q.escalationsList()[0].status, 'open')
    const res = await fetch(`${dashboard.url}/api/escalations/two/resolve`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'resolvedBy=alice&note=kept+both&token=test-token', redirect: 'manual' })
    assert.equal(res.status, 303); assert.equal(res.headers.get('location'), '/'); const esc = q.escalationsList()[0]; assert.equal(esc.status, 'resolved'); assert.equal(esc.resolvedBy, 'alice'); assert.equal(esc.note, 'kept both'); assert.ok(Number.isFinite(esc.resolvedAt))
    const html = await (await fetch(`${dashboard.url}/`)).text(); assert.ok(html.includes('resolved')); assert.ok(html.includes('alice: kept both')); assert.ok(!html.includes('action="/api/escalations/two/resolve"'))
    assert.equal((await fetch(`${dashboard.url}/api/escalations/missing/resolve`, { method: 'POST', body: 'resolvedBy=bob&token=test-token' })).status, 404)
  } finally { await dashboard.close() }
  const plain = await createDashboardServer({ runtime: rt, port: 0 }); try { assert.equal((await fetch(`${plain.url}/api/escalations/two/resolve`, { method: 'POST', body: 'resolvedBy=x' })).status, 404) } finally { await plain.close() }
})
