// SPDX-License-Identifier: MIT
// M3 conflict escalation/HITL record fixtures (ADR-0042).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { WorktreeManager, MergeQueue } from '../../src/mission/worktree.js'
const gitRun = (cwd, args) => { const r = spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@local', ...args], { cwd, encoding: 'utf8', windowsHide: true }); if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr || r.stdout}`); return r.stdout.trim() }
const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), `cairnline-m3-esc-${prefix}-`))
const rm = (d) => { try { fs.rmSync(d, { recursive: true, force: true }) } catch {} }
function setup(prefix) {
  const repo = tmp(prefix + '-repo'); gitRun(repo, ['init', '-b', 'main']); fs.writeFileSync(path.join(repo, 'line.txt'), 'line=base\n'); gitRun(repo, ['add', '-A']); gitRun(repo, ['commit', '-m', 'init']); const root = tmp(prefix + '-root'); const m = new WorktreeManager({ repoDir: repo, worktreeDir: path.join(root, 'workers') })
  const w1 = m.create({ attemptId: 'c1', baseRef: 'main' }); const w2 = m.create({ attemptId: 'c2', baseRef: 'main' }); fs.writeFileSync(path.join(w1.path, 'line.txt'), 'line=one\n'); const c1 = m.commitWorktree(w1.path, 'one'); fs.writeFileSync(path.join(w2.path, 'line.txt'), 'line=two\n'); const c2 = m.commitWorktree(w2.path, 'two')
  const opts = { repoDir: repo, targetBranch: 'cairnline/integration', baseRef: 'main', worktreeDir: path.join(root, 'integration'), queueFile: path.join(root, 'queue.json') }; const q = new MergeQueue(opts); q.enqueue({ id: 'one', ref: c1.branch, taskId: 't1' }); q.enqueue({ id: 'two', ref: c2.branch, taskId: 't2' }); return { q, opts, cleanup: () => { rm(repo); rm(root) } }
}

export default {
  name: 'm3-merge-escalation', version: '0.1.0',
  fixtures: [
    {
      id: 'escalation-open-persisted',
      title: 'Unresolved conflict opens persisted HITL escalation with item/files/taskId',
      async run() {
        const x = setup('open'); try {
          const d = await x.q.drain(); const esc = x.q.escalationsList(); const reopened = new MergeQueue(x.opts).escalationsList()
          const pass = d.results.at(-1).status === 'conflict' && esc.length === 1 && esc[0].id === 'esc:two' && esc[0].status === 'open' && JSON.stringify(esc[0].conflicts) === JSON.stringify(['line.txt']) && esc[0].taskId === 't2' && reopened.length === 1 && reopened[0].status === 'open'
          return { pass, baseline: 'conflicts only return an error; nothing durable for humans to act on', cairnline: `escalation=${esc[0]?.id}; status=${esc[0]?.status}; conflicts=${esc[0]?.conflicts?.join(',')}; persisted=${reopened.length === 1}` } } finally { x.cleanup() }
      },
    },
    {
      id: 'escalation-resolved-by-resolver',
      title: 'Resolver-completed merge marks escalation resolved with resolver/resolvedAt and persists it',
      async run() {
        const x = setup('resolved'); try {
          await x.q.drain(); const retried = await x.q.drain({ resolve: async ({ worktreePath }) => { fs.writeFileSync(path.join(worktreePath, 'line.txt'), 'line=resolved\n') } }); const esc = x.q.escalationsList()[0]; const reopened = new MergeQueue(x.opts).escalationsList()[0]
          const pass = retried.results[0].status === 'merged' && esc.status === 'resolved' && esc.resolvedBy === 'resolver' && Number.isFinite(esc.resolvedAt) && reopened.status === 'resolved'
          return { pass, baseline: 'resolved conflict leaves escalation open forever', cairnline: `merge=${retried.results[0].status}; escalation=${esc.status} by=${esc.resolvedBy}; persisted=${reopened.status}` } } finally { x.cleanup() }
      },
    },
    {
      id: 'escalation-manual-and-clean',
      title: 'Manual resolveEscalation records human/note/time; clean merge creates no escalation',
      async run() {
        const x = setup('manual'); try {
          await x.q.drain(); const resolved = x.q.resolveEscalation('two', { resolvedBy: 'alice', note: 'kept both lines', at: 12345 }); const second = x.q.resolveEscalation('two')
          const cleanOpts = { ...x.opts }; delete cleanOpts.queueFile; const q = new MergeQueue(cleanOpts); q.enqueue({ id: 'only', ref: x.q.status().integrated[0].ref }); const d = await q.drain(); const clean = q.escalationsList().length === 0 && d.integratedCount === 1
          const pass = resolved?.status === 'resolved' && resolved?.resolvedBy === 'alice' && resolved?.note === 'kept both lines' && resolved?.resolvedAt === 12345 && second === null && clean
          return { pass, baseline: 'no manual HITL resolution audit or false escalation on clean merge', cairnline: `manual=${resolved?.status}/${resolved?.resolvedBy}/${resolved?.resolvedAt}; repeat=${second}; cleanEscalations=${q.escalationsList().length}` } } finally { x.cleanup() }
      },
    },
  ],
}
