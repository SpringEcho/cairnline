// SPDX-License-Identifier: MIT
// ADR-0088: accepted proposals -> isolated staging git repo, one branch +
// commit per proposal, unified patch + PR body. Tests use temp directories
// and the real `git` binary (local only; never push).
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { ProposalPipeline } from '../src/learning/proposals.js'
import { createProposalChangeset, defaultGitRunner, renderProposalPrBody, CHANGESET_BASE_BRANCH } from '../src/learning/proposal-changeset.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const NOW = 1700000000000
const GIT_ENV = {
  ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
  GIT_AUTHOR_NAME: 'Test Human', GIT_AUTHOR_EMAIL: 'human@example.test', GIT_COMMITTER_NAME: 'Test Human', GIT_COMMITTER_EMAIL: 'human@example.test',
}

const tmpDir = (t, prefix = 'cairnline-changeset-') => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  t.after(() => { try { fs.rmSync(d, { recursive: true, force: true }) } catch { /* ignore */ } })
  return d
}
const gitRun = (cwd, args, input) => spawnSync('git', args, { cwd, encoding: 'utf8', env: GIT_ENV, windowsHide: true, input })
function gitRaw(cwd, ...args) {
  const r = gitRun(cwd, args)
  assert.equal(r.status, 0, `git ${args.join(' ')} failed: ${r.stderr || r.stdout || (r.error && `${r.error.code}: ${r.error.message}`)}`)
  return r.stdout
}
const gitOut = (cwd, ...args) => gitRaw(cwd, ...args).trim()
const sameSet = (actual, expected, label) => assert.deepEqual([...actual].sort(), [...expected].sort(), label)
// An all-conflict run on a fresh staging root rolls back the unused repo, so treat a missing repo as "no branches".
const listBranches = (repoDir) => (fs.existsSync(repoDir) ? gitOut(repoDir, 'branch', '--format=%(refname:short)').split(/\r?\n/).filter(Boolean) : [])

function buildAccepted({ file = null, clock = 100 } = {}) {
  const pipe = new ProposalPipeline({ file, clock: () => clock })
  const evalP = pipe.recordFailure({ category: 'spec-misunderstanding', reason: 'acceptance requirement missing', evidence: [{ ref: 'attempt:a1', hash: 'sha256:aaa' }], targetVersion: 'worker@1.2.3', taskGoal: 'recover spec' }).proposal
  const skillP = pipe.recordFailure({ category: 'tool-misuse', reason: 'tool CLI exit code 127', evidence: [{ ref: 'trace:skill' }], targetVersion: 'tools@2.0.0' }).proposal
  const policyP = pipe.recordFailure({ category: 'policy-block', reason: 'policy denied SSRF target', evidence: [{ ref: 'trace:policy' }], targetVersion: 'policy@0.4.0' }).proposal
  const contextP = pipe.recordFailure({ category: 'context-loss', reason: 'context truncated after compaction', evidence: [{ ref: 'trace:context' }], targetVersion: 'ctx@1' }).proposal
  const pendingP = pipe.recordFailure({ category: 'tool-misuse', reason: 'still pending review' }).proposal
  const rejectedP = pipe.recordFailure({ category: 'tool-misuse', reason: 'rejected by human' }).proposal
  for (const [p, reviewer, note] of [[evalP, 'alice', 'add regression case'], [skillP, 'bob', 'pin version'], [policyP, 'carol', 'needs approval flow'], [contextP, 'dave', 'raise memory ratio']]) pipe.review(p.id, { decision: 'accept', reviewer, note })
  pipe.review(rejectedP.id, { decision: 'reject', reviewer: 'eve', note: 'duplicate' })
  const expected = [
    [evalP, 'evals', '.json', 'alice', 'add regression case', 'attempt:a1', 'worker@1.2.3'],
    [skillP, 'skills', '.md', 'bob', 'pin version', 'trace:skill', 'tools@2.0.0'],
    [policyP, 'policy', '.md', 'carol', 'needs approval flow', 'trace:policy', 'policy@0.4.0'],
    [contextP, 'context', '.md', 'dave', 'raise memory ratio', 'trace:context', 'ctx@1'],
  ].map(([p, dir, ext, reviewer, note, evidenceRef, targetVersion]) => ({ p, rel: `${dir}/${p.id}${ext}`, reviewer, note, evidenceRef, targetVersion }))
  return { pipe, evalP, skillP, policyP, contextP, pendingP, rejectedP, expected }
}

function seedForeignBranch(outDir, branch, rel, content) {
  const repoDir = path.join(outDir, 'repo')
  fs.mkdirSync(repoDir, { recursive: true })
  gitOut(repoDir, 'init', '-q', '-b', 'main')
  gitOut(repoDir, 'commit', '--allow-empty', '-q', '-m', 'init')
  gitOut(repoDir, 'checkout', '-q', '-b', branch)
  fs.mkdirSync(path.dirname(path.join(repoDir, rel)), { recursive: true })
  fs.writeFileSync(path.join(repoDir, rel), content, 'utf8')
  gitOut(repoDir, 'add', '--', rel)
  gitOut(repoDir, 'commit', '-q', '-m', 'foreign human commit')
  const commit = gitOut(repoDir, 'rev-parse', 'HEAD')
  gitOut(repoDir, 'checkout', '-q', 'main')
  return { repoDir, commit }
}

test('accepted proposals each get one branch + commit + files + non-empty patch + pr-body; main untouched; applied=false', (t) => {
  const dir = tmpDir(t)
  const outDir = path.join(dir, 'staging')
  const { pipe, pendingP, rejectedP, expected } = buildAccepted({ file: path.join(dir, 'learning', 'proposals.json') })
  const proposalsFile = path.join(dir, 'learning', 'proposals.json')
  const fileBefore = fs.readFileSync(proposalsFile, 'utf8')

  const result = createProposalChangeset(pipe, { outDir, now: () => NOW })
  assert.equal(result.outDir, outDir)
  assert.equal(result.repoDir, path.join(outDir, 'repo'))
  assert.equal(result.generatedAt, NOW)
  assert.equal(result.applied, false)
  assert.equal(result.pushed, false)
  assert.equal(result.error, null)
  assert.equal(result.counts.created, 4); assert.equal(result.counts.alreadyCreated, 0); assert.equal(result.counts.conflict, 0); assert.equal(result.counts.error, 0)
  assert.equal(result.counts.skippedPending, 1); assert.equal(result.counts.skippedRejected, 1)
  assert.deepEqual(result.skipped, { pending: 1, rejected: 1, other: 0, filtered: 0 })
  assert.equal(result.items.length, 4)

  const repoDir = result.repoDir
  assert.equal(gitOut(repoDir, 'symbolic-ref', '--short', 'HEAD'), CHANGESET_BASE_BRANCH, 'staging repo must stay on main')
  assert.equal(gitOut(repoDir, 'status', '--porcelain'), '', 'staging worktree must be clean after staging')
  assert.equal(gitOut(repoDir, 'rev-parse', 'refs/heads/main'), result.baseCommit, 'main must not move')
  const branches = gitOut(repoDir, 'branch', '--format=%(refname:short)').split(/\r?\n/).filter(Boolean)
  sameSet(branches, ['main', ...expected.map((e) => `cairnline/proposal/${e.p.id}`)], 'one branch per accepted proposal, nothing for pending/rejected')
  assert.equal(gitOut(repoDir, 'rev-list', '--all', '--count'), '5', 'initial commit + one commit per proposal only')

  for (const e of expected) {
    const item = result.items.find((i) => i.id === e.p.id)
    assert.ok(item, `item for ${e.p.id}`)
    assert.equal(item.status, 'created')
    assert.equal(item.kind, e.p.kind)
    assert.equal(item.branch, `cairnline/proposal/${e.p.id}`)
    assert.match(item.commit, /^[0-9a-f]{40}$/)
    assert.deepEqual(item.files, [e.rel])
    assert.equal(item.artifactPath, path.join(outDir, 'artifacts', e.rel))
    assert.equal(item.patchPath, path.join(outDir, 'patches', `${e.p.id}.patch`))
    assert.equal(item.prBodyPath, path.join(outDir, 'pr', e.p.id, 'pr-body.md'))

    // commit: correct branch/tip, two commits (initial + proposal), authored by Cairnline
    assert.equal(gitOut(repoDir, 'rev-parse', item.branch), item.commit)
    assert.equal(gitOut(repoDir, 'rev-list', '--count', item.branch), '2')
    assert.equal(gitOut(repoDir, 'rev-parse', `${item.branch}^`), result.baseCommit, 'proposal commit sits directly on main')
    assert.equal(gitOut(repoDir, 'show', '-s', '--format=%an|%ae', item.commit), 'Cairnline|cairnline@local')
    assert.match(gitOut(repoDir, 'show', '-s', '--format=%s', item.commit), new RegExp(e.p.id))

    // committed file content equals the materialized artifact (ADR-0085 format)
    const artifact = fs.readFileSync(item.artifactPath, 'utf8')
    const committed = gitRaw(repoDir, 'show', `${item.branch}:${e.rel}`)
    assert.equal(committed, artifact, 'committed blob must equal the artifact file')
    for (const needle of [e.p.id, e.targetVersion, e.reviewer, e.evidenceRef, 'applied', 'false']) assert.ok(artifact.includes(needle), `artifact should include ${needle}`)
    if (e.rel.endsWith('.json')) {
      const parsed = JSON.parse(artifact)
      assert.equal(parsed.applied, false); assert.equal(parsed.decision, 'accepted'); assert.equal(parsed.reviewer, e.reviewer); assert.equal(parsed.targetVersion, e.targetVersion); assert.equal(parsed.generatedAt, NOW)
      assert.deepEqual(parsed.evidence, e.p.evidence)
    } else {
      for (const needle of [`| Reviewer | ${e.reviewer} |`, '| Decision | accepted |', '| Applied | false |', new Date(NOW).toISOString()]) assert.ok(artifact.includes(needle), `artifact md should include ${needle}`)
    }

    // unified patch: non-empty, adds the artifact path, carries the commit subject
    assert.ok(fs.existsSync(item.patchPath), 'patch exists')
    const patch = fs.readFileSync(item.patchPath, 'utf8')
    assert.ok(patch.length > 200, 'patch should be non-trivial')
    assert.ok(patch.includes(`diff --git a/${e.rel} b/${e.rel}`), 'patch touches the artifact path')
    assert.ok(patch.includes('new file mode 100644'))
    assert.ok(patch.includes(`+++ b/${e.rel}`))
    assert.ok(patch.includes(e.p.id), 'patch carries the proposal id in its subject')
    assert.ok(patch.includes('Applied: false'))

    // pr-body: id, kind, reviewer, decision, targetVersion, evidence, files, applied=false notice
    const prBody = fs.readFileSync(item.prBodyPath, 'utf8')
    for (const needle of [e.p.id, String(e.p.kind), e.reviewer, '| Decision | accepted |', e.targetVersion, e.evidenceRef, e.rel, e.patchPath ? `patches/${e.p.id}.patch` : '', '人工审核产物', '未自动生效', 'applied=false', `cairnline/proposal/${e.p.id}`, item.commit, result.baseCommit]) {
      assert.ok(prBody.includes(needle), `pr-body should include ${needle}`)
    }
    assert.ok(prBody.includes(e.note), 'pr-body should include the review note')
  }

  // pending / rejected never processed
  for (const p of [pendingP, rejectedP]) {
    assert.equal(result.items.some((i) => i.id === p.id), false)
    assert.equal(branches.includes(`cairnline/proposal/${p.id}`), false)
  }
  assert.ok(!fs.existsSync(path.join(outDir, 'artifacts', 'skills', `${rejectedP.id}.md`)))

  // caller's pipeline / proposals.json untouched: applied stays false, no materialized metadata from this run
  assert.equal(fs.readFileSync(proposalsFile, 'utf8'), fileBefore, 'proposals.json must not be rewritten')
  for (const e of expected) { const saved = pipe.get(e.p.id); assert.equal(saved.applied, false); assert.equal(saved.materialized, undefined) }

  // the patch actually applies to an independent repo that only has main (how a human opens a PR)
  const consumer = path.join(dir, 'consumer')
  fs.mkdirSync(consumer, { recursive: true })
  gitOut(consumer, 'init', '-q', '-b', 'main')
  gitOut(consumer, 'commit', '--allow-empty', '-q', '-m', 'init')
  for (const e of expected) {
    const item = result.items.find((i) => i.id === e.p.id)
    const am = gitRun(consumer, ['am', '-q'], fs.readFileSync(item.patchPath, 'utf8'))
    assert.equal(am.status, 0, `git am failed for ${e.p.id}: ${am.stderr || am.stdout}`)
    assert.equal(fs.readFileSync(path.join(consumer, e.rel), 'utf8'), fs.readFileSync(item.artifactPath, 'utf8'))
  }
  assert.equal(gitOut(consumer, 'rev-list', '--count', 'HEAD'), '5')
})

test('rerun is idempotent: already-created, no new commits, patches/pr-bodies/artifacts not rewritten; missing mirror files heal', (t) => {
  const dir = tmpDir(t)
  const outDir = path.join(dir, 'staging')
  const { pipe, expected } = buildAccepted()
  const first = createProposalChangeset(pipe, { outDir, now: NOW })
  assert.equal(first.counts.created, 4)
  const repoDir = first.repoDir
  const commitsBefore = first.items.map((i) => `${i.id}:${i.commit}`)
  const totalBefore = gitOut(repoDir, 'rev-list', '--all', '--count')
  const patchesBefore = first.items.map((i) => fs.readFileSync(i.patchPath, 'utf8'))
  const prBodiesBefore = first.items.map((i) => fs.readFileSync(i.prBodyPath, 'utf8'))
  const statBefore = first.items.map((i) => ({ patchMtime: fs.statSync(i.patchPath).mtimeMs, prMtime: fs.statSync(i.prBodyPath).mtimeMs, artifactMtime: fs.statSync(i.artifactPath).mtimeMs }))
  const stateBefore = fs.readFileSync(path.join(outDir, 'state.json'), 'utf8')

  // rerun with a *later* clock: recorded change-sets are still recognised
  const second = createProposalChangeset(pipe, { outDir, now: NOW + 86400000 })
  assert.equal(second.counts.created, 0); assert.equal(second.counts.alreadyCreated, 4); assert.equal(second.counts.conflict, 0); assert.equal(second.counts.error, 0)
  assert.deepEqual(second.items.map((i) => `${i.id}:${i.commit}`), commitsBefore)
  assert.deepEqual(second.items.map((i) => i.status), ['already-created', 'already-created', 'already-created', 'already-created'])
  assert.equal(gitOut(repoDir, 'rev-list', '--all', '--count'), totalBefore, 'no new commit on rerun')
  assert.equal(gitOut(repoDir, 'symbolic-ref', '--short', 'HEAD'), 'main')
  assert.equal(gitOut(repoDir, 'status', '--porcelain'), '')
  second.items.forEach((item, i) => {
    assert.deepEqual(item.files, [expected[i].rel])
    assert.equal(fs.readFileSync(item.patchPath, 'utf8'), patchesBefore[i], 'patch not rewritten')
    assert.equal(fs.readFileSync(item.prBodyPath, 'utf8'), prBodiesBefore[i], 'pr-body not rewritten')
    assert.equal(fs.statSync(item.patchPath).mtimeMs, statBefore[i].patchMtime)
    assert.equal(fs.statSync(item.prBodyPath).mtimeMs, statBefore[i].prMtime)
    assert.equal(fs.statSync(item.artifactPath).mtimeMs, statBefore[i].artifactMtime, 'artifact not rewritten')
  })
  assert.equal(fs.readFileSync(path.join(outDir, 'state.json'), 'utf8'), stateBefore, 'state unchanged on pure rerun')

  // same clock again: still no-op
  const third = createProposalChangeset(pipe, { outDir, now: NOW })
  assert.equal(third.counts.created, 0); assert.equal(third.counts.alreadyCreated, 4)
  assert.equal(gitOut(repoDir, 'rev-list', '--all', '--count'), totalBefore)

  // self-heal: a missing patch file is regenerated from the recorded commit, no new commit
  fs.rmSync(first.items[0].patchPath)
  // self-heal: a missing artifact mirror is restored from the committed blob, never overwritten when present
  const artifactBeforeHeal = fs.readFileSync(first.items[1].artifactPath, 'utf8')
  fs.rmSync(first.items[1].artifactPath)
  const healed = createProposalChangeset(pipe, { outDir, now: NOW + 2 * 86400000 })
  assert.equal(healed.counts.created, 0); assert.equal(healed.counts.alreadyCreated, 4); assert.equal(healed.counts.conflict, 0)
  assert.equal(fs.readFileSync(first.items[0].patchPath, 'utf8'), patchesBefore[0], 'regenerated patch equals the original')
  assert.equal(fs.readFileSync(first.items[1].artifactPath, 'utf8'), artifactBeforeHeal, 'missing artifact mirror restored from the committed blob')
  assert.equal(gitRaw(repoDir, 'show', `${healed.items[1].commit}:${expected[1].rel}`), fs.readFileSync(first.items[1].artifactPath, 'utf8'))
  assert.equal(gitOut(repoDir, 'rev-list', '--all', '--count'), totalBefore, 'healing never adds commits')
  assert.equal(gitOut(repoDir, 'status', '--porcelain'), '')
})

test('pending/rejected/other are skipped, ids filter is honoured, forced applied=false, nothing written when nothing is accepted', (t) => {
  const dir = tmpDir(t)
  const { pipe, skillP, pendingP, rejectedP } = buildAccepted()

  // ids filter: only the listed accepted proposal is staged; other accepted ones are skipped (not conflicts)
  const outFiltered = path.join(dir, 'filtered')
  const filtered = createProposalChangeset(pipe, { outDir: outFiltered, now: NOW, ids: [skillP.id] })
  assert.equal(filtered.counts.created, 1); assert.equal(filtered.counts.skippedFiltered, 3); assert.equal(filtered.counts.skippedPending, 1); assert.equal(filtered.counts.skippedRejected, 1)
  assert.deepEqual(filtered.items.map((i) => i.id), [skillP.id])
  sameSet(gitOut(filtered.repoDir, 'branch', '--format=%(refname:short)').split(/\r?\n/).filter(Boolean), ['main', `cairnline/proposal/${skillP.id}`])
  assert.ok(!fs.existsSync(path.join(outFiltered, 'artifacts', 'evals')))
  assert.ok(!fs.existsSync(path.join(outFiltered, 'artifacts', 'policy')))

  // filter naming only pending/rejected/unknown ids → nothing at all, outDir not created
  for (const ids of [[pendingP.id, rejectedP.id], ['prop_does_not_exist']]) {
    const out = path.join(dir, `none-${ids[0]}`)
    const r = createProposalChangeset(pipe, { outDir: out, now: NOW, ids })
    assert.equal(r.items.length, 0); assert.equal(r.counts.created, 0); assert.equal(r.counts.error, 0)
    assert.ok(!fs.existsSync(out), 'nothing may be created when no accepted proposal is selected')
  }

  // pending + rejected only → empty result, no outDir, no git call needed
  const pipe2 = new ProposalPipeline({ clock: () => 5 })
  const pend = pipe2.recordFailure({ reason: 'tool pending' }).proposal
  const rej = pipe2.recordFailure({ reason: 'tool rejected' }).proposal
  pipe2.review(rej.id, { decision: 'reject', reviewer: 'eve' })
  let gitCalls = 0
  const outNone = path.join(dir, 'none')
  const none = createProposalChangeset(pipe2, { outDir: outNone, now: NOW, runGit: (...a) => { gitCalls++; return defaultGitRunner(...a) } })
  assert.equal(none.items.length, 0); assert.equal(none.applied, false); assert.equal(gitCalls, 0, 'no git command when nothing is accepted')
  assert.deepEqual(none.skipped, { pending: 1, rejected: 1, other: 0, filtered: 0 })
  assert.ok(!fs.existsSync(outNone))

  // 'applied: true' on the input record never leaks into the staged artifact or the result; input records are not mutated
  const bare = [{ id: 'prop_bare', kind: 'skill-draft', status: 'accepted', applied: true, title: 'bare record', evidence: ['ev:bare'], targetVersion: 'v0', reviewedBy: 'zoe', reviewedAt: 1234, draft: { steps: ['x'] } }]
  const outBare = path.join(dir, 'bare')
  const r1 = createProposalChangeset(bare, { outDir: outBare, now: 42 })
  assert.equal(r1.applied, false); assert.equal(r1.items[0].status, 'created')
  assert.equal(bare[0].applied, true, 'caller array records are not mutated'); assert.equal(bare[0].materialized, undefined)
  const text = fs.readFileSync(path.join(outBare, 'artifacts', 'skills', 'prop_bare.md'), 'utf8')
  assert.ok(text.includes('| Applied | false |')); assert.ok(!text.includes('| Applied | true |'))
  const r2 = createProposalChangeset(bare, { outDir: outBare, now: 99 })
  assert.equal(r2.counts.alreadyCreated, 1); assert.equal(r2.items[0].status, 'already-created', 'already-created is stable even when the fallback clock changes')
  assert.equal(fs.readFileSync(path.join(outBare, 'artifacts', 'skills', 'prop_bare.md'), 'utf8'), text)

  // unsupported kind / unsafe id are reported, never written
  const bad = [{ id: 'prop_weird', kind: 'mystery-kind', status: 'accepted' }, { id: '../../escape', kind: 'skill-draft', status: 'accepted' }, { id: 'prop_dot.', kind: 'skill-draft', status: 'accepted' }]
  const outBad = path.join(dir, 'bad')
  const rb = createProposalChangeset(bad, { outDir: outBad, now: 1 })
  assert.deepEqual(rb.items.map((i) => i.status), ['unsupported-kind', 'unsafe-id', 'unsafe-id'])
  assert.equal(rb.counts.unsupportedKind, 1); assert.equal(rb.counts.unsafeId, 2)
  assert.ok(!fs.existsSync(outBad))
})

test('conflicts are reported and existing content is preserved (foreign branch, differing artifact, stale patch, worktree/artifact drift, moved branch, changed proposal)', (t) => {
  const dir = tmpDir(t)
  const { pipe, evalP, skillP, policyP, expected } = buildAccepted()
  const skillRel = expected.find((e) => e.p.id === skillP.id).rel
  const evalRel = expected.find((e) => e.p.id === evalP.id).rel

  // (a) a foreign branch with the same name already exists → conflict, never overwritten; other proposals still stage
  const outA = path.join(dir, 'a')
  const foreign = seedForeignBranch(outA, `cairnline/proposal/${evalP.id}`, evalRel, 'human authored evals\n')
  const ra = createProposalChangeset(pipe, { outDir: outA, now: NOW })
  const ia = ra.items.find((i) => i.id === evalP.id)
  assert.equal(ia.status, 'conflict'); assert.match(ia.reason, /already exists/)
  assert.equal(gitOut(foreign.repoDir, 'rev-parse', `refs/heads/cairnline/proposal/${evalP.id}`), foreign.commit, 'foreign branch tip untouched')
  assert.equal(gitOut(foreign.repoDir, 'show', `cairnline/proposal/${evalP.id}:${evalRel}`), 'human authored evals')
  assert.equal(fs.existsSync(ia.patchPath), false); assert.equal(fs.existsSync(ia.prBodyPath), false)
  assert.equal(ra.counts.conflict, 1); assert.equal(ra.counts.created, 3)
  const stateA = JSON.parse(fs.readFileSync(path.join(outA, 'state.json'), 'utf8'))
  assert.equal(Object.hasOwn(stateA.entries, evalP.id), false, 'conflict must not be recorded as created')
  const ra2 = createProposalChangeset(pipe, { outDir: outA, now: NOW + 1 })
  assert.equal(ra2.items.find((i) => i.id === evalP.id).status, 'conflict', 'still a conflict on rerun')
  assert.equal(ra2.counts.alreadyCreated, 3)

  // (b) outDir/artifacts already holds different content → conflict, artifact untouched, no branch, no state
  const outB = path.join(dir, 'b')
  fs.mkdirSync(path.dirname(path.join(outB, 'artifacts', skillRel)), { recursive: true })
  fs.writeFileSync(path.join(outB, 'artifacts', skillRel), 'human edited draft\n', 'utf8')
  const rb = createProposalChangeset([skillP], { outDir: outB, now: NOW })
  const ib = rb.items[0]
  assert.equal(ib.status, 'conflict'); assert.match(ib.reason, /different content/)
  assert.match(ib.existingSha256, /^[0-9a-f]{64}$/); assert.match(ib.expectedSha256, /^[0-9a-f]{64}$/); assert.notEqual(ib.existingSha256, ib.expectedSha256)
  assert.equal(fs.readFileSync(path.join(outB, 'artifacts', skillRel), 'utf8'), 'human edited draft\n', 'existing artifact preserved')
  assert.deepEqual(listBranches(rb.repoDir).filter((b) => b !== 'main'), [], 'no branch for a conflicted artifact')
  assert.ok(!fs.existsSync(path.join(outB, 'state.json')))
  assert.equal(fs.existsSync(ib.patchPath), false)

  // (c) a stale patch file without a recorded branch → conflict, left untouched, no branch/artifact created
  const outC = path.join(dir, 'c')
  fs.mkdirSync(path.join(outC, 'patches'), { recursive: true })
  fs.writeFileSync(path.join(outC, 'patches', `${skillP.id}.patch`), 'stale patch\n', 'utf8')
  const rc = createProposalChangeset([skillP], { outDir: outC, now: NOW })
  assert.equal(rc.items[0].status, 'conflict'); assert.match(rc.items[0].reason, /patch file already exists/)
  assert.equal(fs.readFileSync(rc.items[0].patchPath, 'utf8'), 'stale patch\n')
  assert.deepEqual(listBranches(rc.repoDir).filter((b) => b !== 'main'), [])
  assert.ok(!fs.existsSync(path.join(outC, 'artifacts')))

  // (d) after creation: uncommitted edit in the staging worktree on the branch → conflict, edit preserved
  const outD = path.join(dir, 'd')
  const rd1 = createProposalChangeset([skillP, policyP], { outDir: outD, now: NOW })
  assert.equal(rd1.counts.created, 2)
  const repoD = rd1.repoDir
  const itemSkill = rd1.items.find((i) => i.id === skillP.id)
  const itemPolicy = rd1.items.find((i) => i.id === policyP.id)
  gitOut(repoD, 'checkout', '-q', itemSkill.branch)
  const worktreeFile = path.join(repoD, skillRel)
  fs.appendFileSync(worktreeFile, '\nhuman work in progress\n', 'utf8')
  const rd2 = createProposalChangeset([skillP, policyP], { outDir: outD, now: NOW + 1 })
  assert.equal(rd2.items.find((i) => i.id === skillP.id).status, 'conflict')
  assert.match(rd2.items.find((i) => i.id === skillP.id).reason, /uncommitted modifications/)
  assert.ok(fs.readFileSync(worktreeFile, 'utf8').includes('human work in progress'), 'worktree edit preserved')
  assert.equal(rd2.items.find((i) => i.id === policyP.id).status, 'already-created', 'other proposals unaffected')
  assert.equal(gitOut(repoD, 'rev-parse', itemSkill.branch), itemSkill.commit, 'no commit made on top of human edit')
  // leaving the branch: human's edit is discarded (git checkout -f) → back to already-created
  gitOut(repoD, 'checkout', '-q', '-f', 'main')
  assert.equal(createProposalChangeset([skillP], { outDir: outD, now: NOW + 2 }).items[0].status, 'already-created')

  // (e) artifact mirror edited after creation → conflict; restored → already-created
  const original = fs.readFileSync(itemPolicy.artifactPath, 'utf8')
  fs.writeFileSync(itemPolicy.artifactPath, original + '\nhand edit\n', 'utf8')
  const rd3 = createProposalChangeset([policyP], { outDir: outD, now: NOW + 3 })
  assert.equal(rd3.items[0].status, 'conflict'); assert.match(rd3.items[0].reason, /artifact file under outDir\/artifacts was modified/)
  assert.ok(fs.readFileSync(itemPolicy.artifactPath, 'utf8').includes('hand edit'), 'artifact edit preserved')
  assert.equal(gitOut(repoD, 'rev-parse', itemPolicy.branch), itemPolicy.commit)
  fs.writeFileSync(itemPolicy.artifactPath, original, 'utf8')
  assert.equal(createProposalChangeset([policyP], { outDir: outD, now: NOW + 4 }).items[0].status, 'already-created')

  // (f) recorded branch deleted (or moved) behind the tool's back → conflict, not silently recreated
  gitOut(repoD, 'branch', '-D', itemPolicy.branch)
  const rd4 = createProposalChangeset([policyP], { outDir: outD, now: NOW + 5 })
  assert.equal(rd4.items[0].status, 'conflict'); assert.match(rd4.items[0].reason, /missing from the staging repository/)
  assert.equal(gitOut(repoD, 'branch', '--format=%(refname:short)', '--list', itemPolicy.branch), '', 'conflicted branch is not recreated')

  // (g) proposal record edited after staging → drift detected as conflict (staged content would be stale)
  const outG = path.join(dir, 'g')
  const rg1 = createProposalChangeset([skillP], { outDir: outG, now: NOW })
  assert.equal(rg1.items[0].status, 'created')
  const edited = { ...skillP, title: 'edited after review', evidence: [{ ref: 'trace:skill' }, { ref: 'trace:extra' }] }
  const rg2 = createProposalChangeset([edited], { outDir: outG, now: NOW + 1 })
  assert.equal(rg2.items[0].status, 'conflict'); assert.match(rg2.items[0].reason, /proposal record changed/)
  assert.equal(gitOut(rg1.repoDir, 'rev-parse', rg1.items[0].branch), rg1.items[0].commit, 'recorded commit remains as staged')
  const rg3 = createProposalChangeset([skillP], { outDir: outG, now: NOW + 2 })
  assert.equal(rg3.items[0].status, 'already-created', 'unchanged record still verifies')

  // (h) staged worktree dirt on main (not ours) blocks new change-sets instead of committing it along
  const outH = path.join(dir, 'h')
  const rh1 = createProposalChangeset([skillP], { outDir: outH, now: NOW })
  fs.writeFileSync(path.join(rh1.repoDir, 'stray.txt'), 'stray\n', 'utf8')
  const rh2 = createProposalChangeset([evalP], { outDir: outH, now: NOW + 1 })
  assert.equal(rh2.items[0].status, 'conflict'); assert.match(rh2.items[0].reason, /uncommitted changes/)
  assert.equal(gitOut(rh1.repoDir, 'rev-parse', 'refs/heads/main'), rh1.baseCommit)
  assert.equal(fs.existsSync(path.join(outH, 'patches', `${evalP.id}.patch`)), false)
  fs.rmSync(path.join(rh1.repoDir, 'stray.txt'))
  assert.equal(createProposalChangeset([evalP], { outDir: outH, now: NOW + 2 }).items[0].status, 'created')
})

test('git unavailable or failing yields structured errors and leaves no polluted state; later healthy runs succeed', (t) => {
  const dir = tmpDir(t)
  const { pipe, evalP, skillP } = buildAccepted()

  // (a) git missing: only the --version probe is attempted, nothing is written
  const outA = path.join(dir, 'unavailable')
  const calls = []
  const missingGit = (args) => { calls.push(args); return { ok: false, status: null, stdout: '', stderr: 'git: spawn ENOENT', error: Object.assign(new Error('spawn git ENOENT'), { code: 'ENOENT' }) } }
  const ra = createProposalChangeset(pipe, { outDir: outA, now: NOW, runGit: missingGit })
  assert.equal(ra.applied, false)
  assert.equal(ra.error.code, 'CHANGESET_GIT_UNAVAILABLE'); assert.match(ra.error.message, /git is not available/)
  assert.equal(ra.counts.created, 0); assert.equal(ra.counts.error, 4)
  assert.equal(ra.items.length, 4)
  for (const item of ra.items) { assert.equal(item.status, 'error'); assert.equal(item.error.code, 'CHANGESET_GIT_UNAVAILABLE'); assert.equal(item.commit, null) }
  assert.equal(calls.length, 1, 'no git command beyond the availability probe')
  assert.ok(!calls[0].includes('push') && !calls[0].includes('init'))
  assert.ok(!fs.existsSync(outA), 'outDir must not be created when git is unavailable')

  // (b) throwing runner is normalised
  const rb = createProposalChangeset([skillP], { outDir: path.join(dir, 'throws'), now: NOW, runGit: () => { throw new Error('boom: spawn failed') } })
  assert.equal(rb.error.code, 'CHANGESET_GIT_UNAVAILABLE'); assert.equal(rb.items[0].status, 'error')
  assert.ok(!fs.existsSync(path.join(dir, 'throws')))

  // (c) failure at commit (fresh outDir, single proposal): item is an error, branch rolled back, files created this run removed, outDir gone
  const outC = path.join(dir, 'commit-fails')
  const failingCommit = (args, opts) => (args.includes('commit') && !args.includes('--allow-empty')) ? { ok: false, status: 1, stdout: '', stderr: 'fatal: simulated commit failure' } : defaultGitRunner(args, opts)
  const rc = createProposalChangeset([skillP], { outDir: outC, now: 777, runGit: failingCommit })
  assert.equal(rc.applied, false); assert.equal(rc.error, null)
  assert.equal(rc.counts.error, 1); assert.equal(rc.counts.created, 0); assert.equal(rc.counts.conflict, 0)
  assert.equal(rc.items[0].status, 'error'); assert.equal(rc.items[0].error.code, 'CHANGESET_GIT_FAILED'); assert.match(rc.items[0].error.message, /simulated commit failure/)
  assert.equal(rc.items[0].commit, null)
  assert.ok(!fs.existsSync(outC), 'failed fresh staging leaves no outDir/artifacts/repo behind')
  // healthy rerun with a different clock succeeds (no stale artifact conflict, no leftover branch)
  const rc2 = createProposalChangeset([skillP], { outDir: outC, now: 888 })
  assert.equal(rc2.items[0].status, 'created'); assert.equal(rc2.counts.created, 1)
  assert.equal(gitOut(rc2.repoDir, 'rev-list', '--all', '--count'), '2')
  sameSet(gitOut(rc2.repoDir, 'branch', '--format=%(refname:short)').split(/\r?\n/).filter(Boolean), ['main', `cairnline/proposal/${skillP.id}`])

  // (d) failure after the commit exists (format-patch): the commit/branch is rolled back, remote state stays consistent
  const outD = path.join(dir, 'patch-fails')
  const failingPatch = (args, opts) => args.includes('format-patch') ? { ok: false, status: 128, stdout: '', stderr: 'fatal: simulated format-patch failure' } : defaultGitRunner(args, opts)
  const rd = createProposalChangeset([skillP, evalP], { outDir: outD, now: 1000, runGit: failingPatch })
  assert.equal(rd.counts.error, 2); assert.equal(rd.counts.created, 0); assert.equal(rd.error, null)
  for (const item of rd.items) { assert.equal(item.status, 'error'); assert.equal(item.error.code, 'CHANGESET_GIT_FAILED'); assert.ok(!calls.some((c) => c.includes('push'))) }
  assert.ok(!fs.existsSync(outD), 'rolled-back fresh staging leaves no outDir behind')
  const rd2 = createProposalChangeset([skillP, evalP], { outDir: outD, now: 2000 })
  assert.equal(rd2.counts.created, 2); assert.equal(rd2.counts.error, 0)
  assert.equal(gitOut(rd2.repoDir, 'rev-list', '--all', '--count'), '3', 'only initial commit + the two healthy proposal commits exist (no orphaned failed commits)')
  for (const item of rd2.items) assert.ok(fs.existsSync(item.patchPath) && fs.statSync(item.patchPath).size > 0)

  // (e) a failure on an *existing* staging repo keeps previously staged change-sets intact
  const re1 = createProposalChangeset([skillP], { outDir: path.join(dir, 'existing'), now: 3000 })
  const outE = path.join(dir, 'existing')
  const re2 = createProposalChangeset([skillP, evalP], { outDir: outE, now: 4000, runGit: failingCommit })
  assert.equal(re2.items.find((i) => i.id === skillP.id).status, 'already-created')
  assert.equal(re2.items.find((i) => i.id === evalP.id).status, 'error')
  assert.equal(gitOut(re1.repoDir, 'symbolic-ref', '--short', 'HEAD'), 'main')
  assert.equal(gitOut(re1.repoDir, 'status', '--porcelain'), '')
  assert.equal(gitOut(re1.repoDir, 'rev-parse', re1.items[0].branch), re1.items[0].commit)
  assert.ok(!fs.existsSync(path.join(outE, 'artifacts', 'evals', `${evalP.id}.json`)), 'rolled-back artifact removed, previously staged artifacts kept')
  assert.ok(fs.existsSync(re1.items[0].artifactPath))
  const re3 = createProposalChangeset([skillP, evalP], { outDir: outE, now: 5000 })
  assert.equal(re3.items.find((i) => i.id === skillP.id).status, 'already-created')
  assert.equal(re3.items.find((i) => i.id === evalP.id).status, 'created')

  // (f) argument guards: missing outDir, invalid prefix, outDir inside a git work tree (the main-repo protection)
  assert.throws(() => createProposalChangeset([skillP], {}), (e) => e.code === 'CHANGESET_INVALID_OUTDIR')
  assert.throws(() => createProposalChangeset([skillP], { outDir: path.join(dir, 'x'), branchPrefix: 'bad prefix' }), (e) => e.code === 'CHANGESET_INVALID_BRANCH_PREFIX')
  assert.throws(() => createProposalChangeset([skillP], { outDir: path.join(dir, 'x'), branchPrefix: '../escape' }), (e) => e.code === 'CHANGESET_INVALID_BRANCH_PREFIX')
  const outer = path.join(dir, 'outer-repo')
  fs.mkdirSync(outer, { recursive: true })
  gitOut(outer, 'init', '-q', '-b', 'main')
  fs.writeFileSync(path.join(outer, 'tracked.txt'), 'keep\n', 'utf8')
  gitOut(outer, 'add', 'tracked.txt'); gitOut(outer, 'commit', '-q', '-m', 'init')
  const nested = path.join(outer, 'staging')
  assert.throws(() => createProposalChangeset([skillP], { outDir: nested, now: 1 }), (e) => e.code === 'CHANGESET_OUTDIR_IN_GIT_REPO')
  assert.ok(!fs.existsSync(nested), 'nothing may be created inside the enclosing repository')
  assert.equal(gitOut(outer, 'status', '--porcelain'), '', 'enclosing repository untouched')
  assert.equal(gitOut(outer, 'rev-list', '--all', '--count'), '1')

  // (g) corrupt state file is a structured error, nothing else is touched
  const outG = path.join(dir, 'corrupt-state')
  fs.mkdirSync(outG, { recursive: true })
  fs.writeFileSync(path.join(outG, 'state.json'), '{not json', 'utf8')
  assert.throws(() => createProposalChangeset([skillP], { outDir: outG, now: 1 }), (e) => e.code === 'CHANGESET_STATE_CORRUPT')
  assert.equal(fs.readFileSync(path.join(outG, 'state.json'), 'utf8'), '{not json')
  assert.ok(!fs.existsSync(path.join(outG, 'repo')))
})

test('renderProposalPrBody escapes proposal-derived text and fences evidence safely', () => {
  const p = { id: 'prop_x', kind: 'skill-draft', title: 'title | with pipe\nand newline', reviewedBy: 'mallory | `x`', status: 'accepted', targetVersion: 'v1', evidence: [{ ref: 'ev ``` fences' }], reviewNote: 'note\nwith newline', draft: { steps: ['a'] } }
  const body = renderProposalPrBody(p, { branch: 'cairnline/proposal/prop_x', commit: 'a'.repeat(40), base: 'b'.repeat(40), files: ['skills/prop_x.md'], fileHashes: { 'skills/prop_x.md': 'c'.repeat(64) }, patch: 'patches/prop_x.patch', generatedAt: NOW })
  assert.ok(body.includes('人工审核产物，未自动生效（applied=false）'))
  assert.ok(body.includes('| Applied | false |'))
  assert.ok(body.includes('mallory'))
  assert.ok(body.includes('````json'), 'fence must be longer than any backtick run inside evidence')
  assert.ok(body.includes('skills/prop_x.md'))
  assert.ok(!body.includes('title | with pipe\nand newline'), 'newlines in title are flattened in table cells')
})

test('CLI prints result JSON: --data-dir/--file/--out, idempotent reruns, nothing accepted exits 0 without dirty files, conflicts exit 1', (t) => {
  const dir = tmpDir(t)
  const dataDir = path.join(dir, 'data')
  const file = path.join(dataDir, 'learning', 'proposals.json')
  const writer = new ProposalPipeline({ file, clock: () => 100 })
  const a = writer.recordFailure({ reason: 'policy denied forbidden target', evidence: [{ ref: 'ev:1' }], targetVersion: 'policy@2', category: 'policy-block' }).proposal
  const p = writer.recordFailure({ reason: 'context truncated' }).proposal
  writer.review(a.id, { decision: 'accept', reviewer: 'carol', note: 'add rule' })
  const cli = path.join(root, 'scripts', 'proposals-pr.mjs')
  const run = (argv) => spawnSync(process.execPath, [cli, ...argv], { encoding: 'utf8', windowsHide: true })
  const diag = (r) => (r.error ? `${r.error.code}: ${r.error.message}` : r.stderr || r.stdout || '')

  const first = run(['--data-dir', dataDir, '--json'])
  if (first.error?.code === 'EPERM') { t.skip('child process spawn is blocked by this sandbox (EPERM); the CLI is exercised outside the sandbox'); return }
  assert.equal(first.status, 0, diag(first)); assert.equal(first.stderr, '')
  const r1 = JSON.parse(first.stdout)
  assert.equal(r1.applied, false); assert.equal(r1.pushed, false); assert.equal(r1.outDir, path.join(dataDir, 'proposal-changesets'))
  assert.equal(r1.counts.created, 1); assert.equal(r1.counts.skippedPending, 1)
  assert.equal(r1.items[0].id, a.id); assert.equal(r1.items[0].status, 'created'); assert.equal(r1.items[0].branch, `cairnline/proposal/${a.id}`)
  assert.ok(fs.existsSync(r1.items[0].patchPath)); assert.ok(fs.existsSync(r1.items[0].prBodyPath))
  assert.ok(fs.readFileSync(r1.items[0].prBodyPath, 'utf8').includes('人工审核产物'))
  assert.equal(new ProposalPipeline({ file }).get(a.id).applied, false)

  const second = run(['--data-dir', dataDir])
  assert.equal(second.status, 0, diag(second))
  const r2 = JSON.parse(second.stdout)
  assert.equal(r2.counts.created, 0); assert.equal(r2.counts.alreadyCreated, 1)
  assert.equal(r2.items[0].commit, r1.items[0].commit, 'rerun produced no new commit')

  const out2 = path.join(dir, 'cli-out')
  const third = run(['--file', file, '--out', out2, '--ids', a.id])
  assert.equal(third.status, 0, diag(third))
  const r3 = JSON.parse(third.stdout)
  assert.equal(r3.outDir, out2); assert.equal(r3.counts.created, 1)
  assert.ok(fs.existsSync(path.join(out2, 'repo', '.git')))
  assert.deepEqual(JSON.parse(run(['--file', file, '--out', out2, '--ids', p.id]).stdout).items, [], 'pending id filter yields no items')

  // pending-only store → exit 0, empty result, outDir not created
  const pendingFile = path.join(dir, 'pending-only', 'proposals.json')
  new ProposalPipeline({ file: pendingFile, clock: () => 1 }).recordFailure({ reason: 'context truncated' })
  const pendingOut = path.join(dir, 'pending-out')
  const fourth = run(['--file', pendingFile, '--out', pendingOut])
  assert.equal(fourth.status, 0, diag(fourth))
  const r4 = JSON.parse(fourth.stdout)
  assert.equal(r4.items.length, 0); assert.equal(r4.counts.skippedPending, 1); assert.equal(r4.applied, false)
  assert.ok(!fs.existsSync(pendingOut), 'no dirty files when nothing is accepted')

  // missing proposals file → exit 0 JSON note, nothing written
  const missingOut = path.join(dir, 'missing-out')
  const missing = run(['--data-dir', path.join(dir, 'does-not-exist')])
  assert.equal(missing.status, 0, diag(missing))
  const r5 = JSON.parse(missing.stdout)
  assert.match(r5.note, /No proposals file/); assert.equal(r5.items.length, 0); assert.equal(r5.applied, false)
  assert.ok(!fs.existsSync(missingOut))

  // conflict → exit 1 but JSON still reports every item
  const out3 = path.join(dir, 'conflict-out')
  fs.mkdirSync(path.join(out3, 'patches'), { recursive: true })
  fs.writeFileSync(path.join(out3, 'patches', `${a.id}.patch`), 'stale\n', 'utf8')
  const conflicted = run(['--file', file, '--out', out3])
  assert.equal(conflicted.status, 1, diag(conflicted))
  const r6 = JSON.parse(conflicted.stdout)
  assert.equal(r6.counts.conflict, 1); assert.equal(r6.items[0].status, 'conflict'); assert.equal(r6.applied, false)
  assert.equal(fs.readFileSync(path.join(out3, 'patches', `${a.id}.patch`), 'utf8'), 'stale\n')

  // corrupt store → exit 1 JSON error
  const corruptFile = path.join(dir, 'corrupt', 'proposals.json')
  fs.mkdirSync(path.dirname(corruptFile), { recursive: true })
  fs.writeFileSync(corruptFile, '{oops', 'utf8')
  const corrupt = run(['--file', corruptFile, '--out', path.join(dir, 'corrupt-out')])
  assert.equal(corrupt.status, 1)
  const r7 = JSON.parse(corrupt.stdout)
  assert.equal(r7.ok, false); assert.equal(r7.error.code, 'PROPOSAL_STORE_CORRUPT')

  // usage errors → exit 1, usage on stderr
  assert.equal(run([]).status, 1)
  assert.equal(run(['--file', file]).status, 1)
  assert.match(run(['--bogus']).stderr, /unknown argument/)
  assert.equal(run(['--help']).status, 0)
})
