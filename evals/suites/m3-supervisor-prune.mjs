// SPDX-License-Identifier: MIT
// ADR-0039: MissionSupervisor periodic worktree pruning fixtures.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { WorktreeManager, MergeQueue } from '../../src/mission/worktree.js'
import { MissionRuntime } from '../../src/mission/runtime.js'
import { MissionSupervisor } from '../../src/mission/supervisor.js'
const gitRun = (cwd, args) => { const r = spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@local', ...args], { cwd, encoding: 'utf8', windowsHide: true }); if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr || r.stdout}`); return r.stdout.trim() }
const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), `cairnline-m3-sup-${prefix}-`))
const rm = (d) => { try { fs.rmSync(d, { recursive: true, force: true }) } catch {} }
function initRepo(prefix) { const repo = tmp(prefix); gitRun(repo, ['init', '-b', 'main']); fs.writeFileSync(path.join(repo, 'a.txt'), 'base\n'); gitRun(repo, ['add', '-A']); gitRun(repo, ['commit', '-m', 'init']); return repo }
function activeMission() { const rt = new MissionRuntime({ clock: () => Date.now() }); rt.createMission({ id: 'm', goal: 'prune' }); rt.acceptPlan('m', { tasks: [{ id: 'a', goal: 'work', maxAttempts: 2 }] }); rt.armMission('m', { expectedRevision: rt.getMission('m').revision }); rt.startMission('m', { expectedRevision: rt.getMission('m').revision }); const attempt = rt.claimTask('a', { workerId: 'w', sessionId: 's', missionId: 'm', ttlMs: 60000 }); return { rt, attempt } }

export default {
  name: 'm3-supervisor-prune', version: '0.1.0',
  fixtures: [
    {
      id: 'supervisor-prune-active-protected',
      title: 'Supervisor tick prunes stale worker worktrees/branches while protecting active attempt worktree',
      async run() {
        const repo = initRepo('active'); const root = tmp('active-root'); try {
          const m = new WorktreeManager({ repoDir: repo, worktreeDir: root }); const { rt, attempt } = activeMission(); const stale = m.create({ attemptId: 'stale-1', baseRef: 'main' }); const active = m.create({ attemptId: attempt.id, baseRef: 'main' })
          const tick = await new MissionSupervisor({ runtime: rt, worktreeManager: m, worktreeMaxAgeMs: 0 }).tick({ now: Date.now() })
          const pass = JSON.stringify(tick.prunedWorktrees.removedIds) === JSON.stringify(['stale-1']) && !fs.existsSync(stale.path) && fs.existsSync(active.path) && gitRun(repo, ['branch', '--list', stale.branch]) === '' && gitRun(repo, ['branch', '--list', active.branch]).includes(active.branch) && tick.prunedWorktrees.keptItems.some((k) => k.attemptId === attempt.id && k.reason === 'active')
          return { pass, baseline: 'stale worktrees only cleaned manually; active worker collateral risk', cairnline: `removed=${tick.prunedWorktrees.removedIds.join(',')}; keptActive=${tick.prunedWorktrees.keptItems.map((k) => k.attemptId + ':' + k.reason).join(',')}; branchDeleted=${gitRun(repo, ['branch', '--list', stale.branch]) === ''}` } } finally { rm(repo); rm(root) }
      },
    },
    {
      id: 'supervisor-prune-age-integration',
      title: 'Tick honors worktreeMaxAgeMs and never prunes integration worktree',
      async run() {
        const repo = initRepo('age'); const root = tmp('age-root'); try {
          const m = new WorktreeManager({ repoDir: repo, worktreeDir: path.join(root, 'workers') }); const { rt } = activeMission(); const old = m.create({ attemptId: 'old-1', baseRef: 'main' }); const young = m.create({ attemptId: 'young-1', baseRef: 'main' })
          const now = Date.now(); const oldTime = new Date(now - 10_000); fs.utimesSync(old.path, oldTime, oldTime); fs.utimesSync(young.path, new Date(now), new Date(now))
          const q = new MergeQueue({ repoDir: repo, targetBranch: 'cairnline/integration', baseRef: 'main', worktreeDir: path.join(root, 'workers') }); q.enqueue({ id: 'noop', ref: old.branch }); const integration = q._ensureIntegration()
          const tick = await new MissionSupervisor({ runtime: rt, worktreeManager: m, worktreeMaxAgeMs: 5000 }).tick({ now })
          const pass = JSON.stringify(tick.prunedWorktrees.removedIds) === JSON.stringify(['old-1']) && fs.existsSync(integration) && fs.existsSync(young.path) && tick.prunedWorktrees.keptItems.some((k) => k.attemptId === 'young-1' && k.reason === 'young')
          return { pass, baseline: 'periodic cleanup deletes young work or integration worktree', cairnline: `removed=${tick.prunedWorktrees.removedIds.join(',')}; kept=${tick.prunedWorktrees.keptItems.map((k) => k.attemptId + ':' + k.reason).join(',')}; integrationKept=${fs.existsSync(integration)}` } } finally { rm(repo); rm(root) }
      },
    },
    {
      id: 'supervisor-prune-disabled-default',
      title: 'Supervisor without worktreeManager reports prunedWorktrees null',
      async run() {
        const { rt } = activeMission(); const tick = await new MissionSupervisor({ runtime: rt }).tick({ now: Date.now() }); const pass = tick.prunedWorktrees === null
        return { pass, baseline: 'tick unexpectedly touches filesystem without manager', cairnline: `prunedWorktrees=${tick.prunedWorktrees}` }
      },
    },
  ],
}
