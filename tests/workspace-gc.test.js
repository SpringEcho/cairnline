// SPDX-License-Identifier: MIT
// M2 workspaceCommit git verification + ArtifactStore GC tests (ADR-0020).
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { verifyGitCommit, resolveGitHead } from '../src/mission/workspace.js'
import { ArtifactStore } from '../src/mission/artifacts.js'
import { MissionRuntime } from '../src/mission/runtime.js'

function tempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `cairnline-ws-${prefix}-`))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

function git(cwd, args) {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', timeout: 10000, windowsHide: true })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr || r.stdout}`)
  return (r.stdout || '').trim()
}

function makeRepo(dir) {
  git(dir, ['init', '-q'])
  git(dir, ['config', 'user.email', 'cairnline-test@example.invalid'])
  git(dir, ['config', 'user.name', 'Cairnline Test'])
  git(dir, ['config', 'commit.gpgsign', 'false'])
  fs.writeFileSync(path.join(dir, 'README.md'), '# fixture\n', 'utf8')
  git(dir, ['add', 'README.md'])
  git(dir, ['commit', '-q', '-m', 'initial commit'])
  return git(dir, ['rev-parse', 'HEAD'])
}

test('verifyGitCommit resolves real commit objects and rejects unknown/malicious commitish values', (t) => {
  const dir = tempDir(t, 'git')
  const head = makeRepo(dir)
  assert.match(head, /^[a-f0-9]{40}$/)
  assert.equal(resolveGitHead(dir), head)
  assert.equal(verifyGitCommit(dir, head), true)
  assert.equal(verifyGitCommit(dir, head.slice(0, 10)), true, 'abbreviated commit resolves')
  assert.equal(verifyGitCommit(dir, 'HEAD'), true)
  assert.equal(verifyGitCommit(dir, 'f'.repeat(40)), false)
  assert.equal(verifyGitCommit(dir, '--help'), false)
  assert.equal(verifyGitCommit(dir, '-n'), false)
  assert.equal(verifyGitCommit(dir, 'HEAD; echo pwned'), false)
  assert.equal(verifyGitCommit(path.join(dir, 'missing'), head), false)
  assert.equal(resolveGitHead(path.join(dir, 'missing')), null)
})

test('MissionRuntime rejects unresolvable checkpoint.workspaceCommit before submit and accepts a real git commit', (t) => {
  const dir = tempDir(t, 'runtime')
  const repo = path.join(dir, 'repo'); fs.mkdirSync(repo)
  const head = makeRepo(repo)
  const store = new ArtifactStore({ dir: path.join(dir, 'artifacts') })
  const rt = new MissionRuntime({ clock: () => 1_000_000, workspaceDir: repo, artifacts: store })
  rt.createMission({ id: 'm1', goal: 'verify workspace' })
  rt.acceptPlan('m1', { tasks: [{ id: 'a', goal: 'work', maxAttempts: 1 }] })
  rt.armMission('m1', { expectedRevision: rt.getMission('m1').revision })
  rt.startMission('m1', { expectedRevision: rt.getMission('m1').revision })
  const att = rt.claimTask('a', { workerId: 'w' })
  assert.throws(() => rt.submitAttempt(att.id, { epoch: att.epoch, checkpoint: { sessionSeq: 1, workspaceCommit: 'f'.repeat(40) } }), (e) => e.code === 'CHECKPOINT_CORRUPT')
  assert.equal(rt.getAttempt(att.id).status, 'active', 'rejected checkpoint leaves attempt active')
  const snapshot = store.put('workspace diff summary')
  rt.submitAttempt(att.id, { epoch: att.epoch, output: { files: ['README.md'] }, checkpoint: { sessionSeq: 1, workspaceCommit: head, artifactRefs: [snapshot.ref] } })
  const evidence = store.put('tests passed')
  rt.recordEvaluation('a', { attemptId: att.id, epoch: att.epoch, verdict: 'pass', evidence: [{ hash: evidence.ref }] })
  assert.equal(rt.getMission('m1').status, 'completed')
  assert.equal(rt.getAttempt(att.id).checkpoint.workspaceCommit, head)
  // A custom workspaceVerifier is honored instead of git.
  const rt2 = new MissionRuntime({ clock: () => 1_000_000, workspaceVerifier: (commit) => commit === 'allowed-commit' })
  rt2.createMission({ id: 'm2', goal: 'custom verifier' }); rt2.acceptPlan('m2', { tasks: [{ id: 'a', goal: 'x' }] })
  rt2.armMission('m2', { expectedRevision: rt2.getMission('m2').revision }); rt2.startMission('m2', { expectedRevision: rt2.getMission('m2').revision })
  const a2 = rt2.claimTask('a', { workerId: 'w' })
  assert.throws(() => rt2.submitAttempt(a2.id, { epoch: a2.epoch, checkpoint: { sessionSeq: 1, workspaceCommit: 'denied' } }), (e) => e.code === 'CHECKPOINT_CORRUPT')
  assert.equal(rt2.submitAttempt(a2.id, { epoch: a2.epoch, checkpoint: { sessionSeq: 1, workspaceCommit: 'allowed-commit' } }).status, 'submitted')
})

test('ArtifactStore gc removes expired artifacts (dry-run safe) then trims oldest by maxBytes and supports delete', (t) => {
  const dir = tempDir(t, 'gc')
  let now = 1000
  const store = new ArtifactStore({ dir: path.join(dir, 'artifacts'), clock: () => now, maxAgeMs: 1500 })
  const old = store.put('old')
  now = 2000
  const mid = store.put('mid-payload')
  now = 3000
  const fresh = store.put('fresh')
  let stats = store.stats()
  assert.equal(stats.count, 3); assert.equal(stats.totalBytes, 3 + 11 + 5)
  assert.equal(stats.oldestCreatedAt, 1000); assert.equal(stats.newestCreatedAt, 3000); assert.equal(stats.maxAgeMs, 1500)
  const dry = store.gc({ now: 3500, dryRun: true })
  assert.deepEqual(dry.removed, [old.ref])
  assert.equal(dry.dryRun, true); assert.equal(dry.remainingCount, 2); assert.equal(store.stats().count, 3, 'dry run does not delete')
  const aged = store.gc({ now: 3500 })
  assert.deepEqual(aged.removed, [old.ref])
  assert.equal(aged.freedBytes, 3); assert.equal(aged.remainingCount, 2)
  assert.equal(store.verify(old.ref), false); assert.equal(store.has(old.ref), false)
  assert.equal(store.verify(mid.ref), true); assert.equal(store.verify(fresh.ref), true)
  // Quota only: total 16 -> remove oldest (mid, 11 bytes) so remaining 5 <= 5.
  const quota = store.gc({ now: 3600, maxAgeMs: 100000, maxBytes: 5 })
  assert.deepEqual(quota.removed, [mid.ref])
  assert.equal(quota.remainingBytes, 5); assert.equal(quota.remainingCount, 1)
  assert.equal(store.verify(mid.ref), false); assert.equal(store.verify(fresh.ref), true)
  assert.equal(store.delete(fresh.ref), true)
  assert.equal(store.delete(fresh.ref), false)
  assert.equal(store.stats().count, 0)
  assert.equal(store.delete('not-a-ref'), false)
})
