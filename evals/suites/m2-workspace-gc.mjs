// SPDX-License-Identifier: MIT
// M2 workspaceCommit verification + ArtifactStore GC fixtures (ADR-0020).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { verifyGitCommit, resolveGitHead } from '../../src/mission/workspace.js'
import { ArtifactStore } from '../../src/mission/artifacts.js'
import { MissionRuntime } from '../../src/mission/runtime.js'

function git(cwd, args) {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', timeout: 10000, windowsHide: true })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr || r.stdout}`)
  return (r.stdout || '').trim()
}
function makeRepo(dir) {
  git(dir, ['init', '-q']); git(dir, ['config', 'user.email', 'cairnline-test@example.invalid']); git(dir, ['config', 'user.name', 'Cairnline Test']); git(dir, ['config', 'commit.gpgsign', 'false'])
  fs.writeFileSync(path.join(dir, 'README.md'), '# fixture\n', 'utf8'); git(dir, ['add', 'README.md']); git(dir, ['commit', '-q', '-m', 'initial commit'])
  return git(dir, ['rev-parse', 'HEAD'])
}

export default {
  name: 'm2-workspace-gc',
  version: '0.1.0',
  fixtures: [
    {
      id: 'workspace-git-verify',
      title: 'verifyGitCommit resolves real commits and rejects unknown or option-like commitish values',
      async run() {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cairnline-m2-git-'))
        try {
          const head = makeRepo(dir)
          const pass = /^[a-f0-9]{40}$/.test(head) && resolveGitHead(dir) === head && verifyGitCommit(dir, head) && verifyGitCommit(dir, head.slice(0, 10)) && verifyGitCommit(dir, 'HEAD') && !verifyGitCommit(dir, 'f'.repeat(40)) && !verifyGitCommit(dir, '--help') && !verifyGitCommit(dir, '-n') && !verifyGitCommit(dir, 'HEAD; echo pwned') && !verifyGitCommit(path.join(dir, 'missing'), head)
          return { pass, baseline: 'workspaceCommit stored as an unverified string', cairnline: `head=${head.slice(0, 10)}…; valid=${verifyGitCommit(dir, head)}; abbreviated=${verifyGitCommit(dir, head.slice(0, 10))}; invalid=${verifyGitCommit(dir, 'f'.repeat(40))}; optionInjection=${verifyGitCommit(dir, '-n')}` }
        } finally { fs.rmSync(dir, { recursive: true, force: true }) }
      },
    },
    {
      id: 'runtime-workspace-checkpoint',
      title: 'MissionRuntime rejects unresolvable workspaceCommit before submit, accepts real git commit, and leaves state unchanged on rejection',
      async run() {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cairnline-m2-ws-'))
        try {
          const repo = path.join(dir, 'repo'); fs.mkdirSync(repo); const head = makeRepo(repo)
          const store = new ArtifactStore({ dir: path.join(dir, 'artifacts') })
          const rt = new MissionRuntime({ clock: () => 1_000_000, workspaceDir: repo, artifacts: store })
          rt.createMission({ id: 'm1', goal: 'verify workspace' }); rt.acceptPlan('m1', { tasks: [{ id: 'a', goal: 'work', maxAttempts: 1 }] })
          rt.armMission('m1', { expectedRevision: rt.getMission('m1').revision }); rt.startMission('m1', { expectedRevision: rt.getMission('m1').revision })
          const att = rt.claimTask('a', { workerId: 'w' })
          let rejected = false
          try { rt.submitAttempt(att.id, { epoch: att.epoch, checkpoint: { sessionSeq: 1, workspaceCommit: 'f'.repeat(40) } }) } catch (e) { rejected = e.code === 'CHECKPOINT_CORRUPT' }
          const stillActive = rt.getAttempt(att.id).status === 'active'
          const snapshot = store.put('workspace diff summary'); const evidence = store.put('tests passed')
          rt.submitAttempt(att.id, { epoch: att.epoch, checkpoint: { sessionSeq: 1, workspaceCommit: head, artifactRefs: [snapshot.ref] } })
          rt.recordEvaluation('a', { attemptId: att.id, epoch: att.epoch, verdict: 'pass', evidence: [{ hash: evidence.ref }] })
          const pass = rejected && stillActive && rt.getMission('m1').status === 'completed' && rt.getAttempt(att.id).checkpoint.workspaceCommit === head
          return { pass, baseline: 'invalid workspace commit accepted as opaque string', cairnline: `invalidRejected=${rejected}; rejectedWithoutStateChange=${stillActive}; validCommit=${head.slice(0, 10)}… accepted; final=${rt.getMission('m1').status}` }
        } finally { fs.rmSync(dir, { recursive: true, force: true }) }
      },
    },
    {
      id: 'artifact-gc-age-dryrun',
      title: 'ArtifactStore gc expires old artifacts, supports dry-run without deleting, and persists stats',
      async run() {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cairnline-m2-gc-age-'))
        try {
          let now = 1000
          const store = new ArtifactStore({ dir: path.join(dir, 'artifacts'), clock: () => now, maxAgeMs: 1500 })
          const old = store.put('old'); now = 2000; const mid = store.put('mid-payload'); now = 3000; const fresh = store.put('fresh')
          const stats = store.stats()
          const dry = store.gc({ now: 3500, dryRun: true })
          const keptAfterDry = store.stats().count === 3
          const aged = store.gc({ now: 3500 })
          const pass = stats.count === 3 && stats.totalBytes === 19 && stats.maxAgeMs === 1500 && dry.removed.length === 1 && dry.removed[0] === old.ref && dry.remainingCount === 2 && keptAfterDry && aged.removed.length === 1 && aged.removed[0] === old.ref && aged.freedBytes === 3 && aged.remainingBytes === 16 && !store.verify(old.ref) && store.verify(mid.ref) && store.verify(fresh.ref)
          return { pass, baseline: 'artifacts accumulate forever; no retention', cairnline: `stats=${stats.count}/${stats.totalBytes}B; dryRunRemoved=${dry.removed.length} kept=${keptAfterDry}; agedRemoved=${aged.removed.length} freed=${aged.freedBytes}B remaining=${aged.remainingBytes}B` }
        } finally { fs.rmSync(dir, { recursive: true, force: true }) }
      },
    },
    {
      id: 'artifact-gc-quota-delete',
      title: 'ArtifactStore gc trims oldest artifacts to fit maxBytes; delete removes blob+meta and is idempotent',
      async run() {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cairnline-m2-gc-quota-'))
        try {
          let now = 1000
          const store = new ArtifactStore({ dir: path.join(dir, 'artifacts'), clock: () => now })
          const old = store.put('old'); now = 2000; const mid = store.put('mid-payload'); now = 3000; const fresh = store.put('fresh')
          const quota = store.gc({ now: 3600, maxAgeMs: 100000, maxBytes: 5 })
          const pass1 = quota.removed.length === 2 && quota.removed.includes(old.ref) && quota.removed.includes(mid.ref) && quota.remainingBytes === 5 && quota.remainingCount === 1 && store.verify(fresh.ref) && !store.verify(old.ref) && !store.verify(mid.ref)
          const del = store.delete(fresh.ref)
          const delAgain = store.delete(fresh.ref)
          const pass = pass1 && del === true && delAgain === false && store.stats().count === 0 && store.delete('not-a-ref') === false
          return { pass, baseline: 'no byte quota or deletion path', cairnline: `quotaRemoved=${quota.removed.length} remaining=${quota.remainingBytes}B/${quota.remainingCount}; delete=${del} deleteAgain=${delAgain}; finalCount=${store.stats().count}` }
        } finally { fs.rmSync(dir, { recursive: true, force: true }) }
      },
    },
  ],
}
