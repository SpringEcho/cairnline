// SPDX-License-Identifier: MIT
// ADR-0085: accepted proposal -> staged materialization artifacts tests.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { ProposalPipeline } from '../src/learning/proposals.js'
import { materializeAccepted, MATERIALIZE_KINDS } from '../src/learning/proposal-materializer.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const tmpDir = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cairnline-materialize-')); t.after(() => { try { fs.rmSync(d, { recursive: true, force: true }) } catch {} }); return d }

test('materializeAccepted writes one file per kind only for accepted proposals; applied stays false; provenance is embedded', (t) => {
  const dir = tmpDir(t); const outDir = path.join(dir, 'staged'); const pipe = new ProposalPipeline({ clock: () => 1000 })
  const evalP = pipe.recordFailure({ category: 'spec-misunderstanding', reason: 'acceptance requirement missing', evidence: [{ ref: 'attempt:a1', hash: 'sha256:aaa' }], targetVersion: 'worker@1.2.3', taskGoal: 'recover spec' }).proposal
  const skillP = pipe.recordFailure({ category: 'tool-misuse', reason: 'tool CLI exit code 127', evidence: [{ ref: 'trace:skill' }], targetVersion: 'tools@2.0.0' }).proposal
  const policyP = pipe.recordFailure({ category: 'policy-block', reason: 'policy denied SSRF target', evidence: [{ ref: 'trace:policy' }], targetVersion: 'policy@0.4.0' }).proposal
  const contextP = pipe.recordFailure({ category: 'context-loss', reason: 'context truncated after compaction', evidence: [{ ref: 'trace:context' }], targetVersion: 'ctx@1' }).proposal
  const pendingP = pipe.recordFailure({ category: 'tool-misuse', reason: 'still pending review' }).proposal
  const rejectedP = pipe.recordFailure({ category: 'tool-misuse', reason: 'rejected by human' }).proposal
  assert.deepEqual([evalP.kind, skillP.kind, policyP.kind, contextP.kind], ['eval-case', 'skill-draft', 'policy-rule', 'context-adjustment'])
  for (const [p, reviewer, note] of [[evalP, 'alice', 'add regression case'], [skillP, 'bob', 'pin version'], [policyP, 'carol', 'needs approval flow'], [contextP, 'dave', 'raise memory ratio']]) pipe.review(p.id, { decision: 'accept', reviewer, note })
  pipe.review(rejectedP.id, { decision: 'reject', reviewer: 'eve', note: 'duplicate' })

  const result = materializeAccepted(pipe, { outDir, now: 5000 })
  assert.equal(result.outDir, outDir); assert.equal(result.generatedAt, 5000)
  assert.equal(result.counts.materialized, 4); assert.equal(result.counts.conflict, 0)
  assert.deepEqual(result.skipped, { pending: 1, rejected: 1, other: 0 })
  const byId = new Map(result.items.map((i) => [i.id, i]))
  const expected = [[evalP, 'evals', '.json'], [skillP, 'skills', '.md'], [policyP, 'policy', '.md'], [contextP, 'context', '.md']]
  for (const [p, sub, ext] of expected) {
    const rel = `${sub}/${p.id}${ext}`
    assert.equal(byId.get(p.id).action, 'materialized'); assert.equal(byId.get(p.id).path, rel)
    assert.ok(fs.existsSync(path.join(outDir, rel)), `${rel} should exist`)
    const saved = pipe.get(p.id)
    assert.equal(saved.status, 'accepted'); assert.equal(saved.applied, false, 'materialization must never set applied=true')
    assert.equal(saved.materialized.at, 5000); assert.equal(saved.materialized.path, rel); assert.equal(saved.materialized.outDir, outDir); assert.match(saved.materialized.sha256, /^[0-9a-f]{64}$/)
  }
  assert.ok(!fs.existsSync(path.join(outDir, 'evals', `${pendingP.id}.json`))); assert.ok(!fs.existsSync(path.join(outDir, 'skills', `${pendingP.id}.md`)))
  assert.ok(!fs.existsSync(path.join(outDir, 'evals', `${rejectedP.id}.json`))); assert.ok(!fs.existsSync(path.join(outDir, 'skills', `${rejectedP.id}.md`)))
  assert.equal(pipe.get(pendingP.id).status, 'pending_review'); assert.equal(pipe.get(pendingP.id).materialized, undefined)
  assert.equal(pipe.get(rejectedP.id).status, 'rejected'); assert.equal(pipe.get(rejectedP.id).materialized, undefined); assert.equal(pipe.get(rejectedP.id).applied, false)

  const evalArtifact = JSON.parse(fs.readFileSync(path.join(outDir, 'evals', `${evalP.id}.json`), 'utf8'))
  assert.equal(evalArtifact.id, evalP.id); assert.equal(evalArtifact.kind, 'eval-case'); assert.equal(evalArtifact.targetVersion, 'worker@1.2.3')
  assert.deepEqual(evalArtifact.evidence, [{ ref: 'attempt:a1', hash: 'sha256:aaa' }])
  assert.equal(evalArtifact.reviewer, 'alice'); assert.equal(evalArtifact.reviewNote, 'add regression case'); assert.equal(evalArtifact.decision, 'accepted')
  assert.equal(evalArtifact.generatedAt, 5000); assert.equal(evalArtifact.applied, false); assert.equal(evalArtifact.draft.case.goal, 'recover spec')
  assert.ok(Number.isFinite(evalArtifact.reviewedAt))
  const skillMd = fs.readFileSync(path.join(outDir, 'skills', `${skillP.id}.md`), 'utf8')
  for (const needle of [skillP.id, 'tools@2.0.0', '| Reviewer | bob |', '| Decision | accepted |', '| Applied | false |', new Date(5000).toISOString(), 'trace:skill', '"steps"', 'pin version', 'not an active skill']) assert.ok(skillMd.includes(needle), `skill md should include ${needle}`)
  const policyMd = fs.readFileSync(path.join(outDir, 'policy', `${policyP.id}.md`), 'utf8')
  for (const needle of [policyP.id, 'policy@0.4.0', 'carol', 'trace:policy', '"effect": "ask"', '| Applied | false |']) assert.ok(policyMd.includes(needle), `policy md should include ${needle}`)
  const contextMd = fs.readFileSync(path.join(outDir, 'context', `${contextP.id}.md`), 'utf8')
  for (const needle of [contextP.id, 'ctx@1', 'dave', 'trace:context', 'memory_ratio', '| Generated at | ' + new Date(5000).toISOString() + ' |']) assert.ok(contextMd.includes(needle), `context md should include ${needle}`)
  assert.deepEqual(Object.keys(MATERIALIZE_KINDS).sort(), ['context-adjustment', 'eval-case', 'policy-rule', 'skill-draft'])
})

test('materialized metadata persists, reruns are idempotent and never rewrite existing files', (t) => {
  const dir = tmpDir(t); const file = path.join(dir, 'learning', 'proposals.json'); const outDir = path.join(dir, 'staged')
  const writer = new ProposalPipeline({ file, clock: () => 100 })
  const a = writer.recordFailure({ reason: 'tool exit code 127: command not found', evidence: [{ ref: 'trace:1' }], targetVersion: 'tool@9' }).proposal
  const b = writer.recordFailure({ reason: 'tool misuse pending' }).proposal
  writer.review(a.id, { decision: 'accept', reviewer: 'alice', note: 'ok' })
  assert.equal(a.applied, false)

  const first = materializeAccepted(new ProposalPipeline({ file }), { outDir, now: 5000 })
  assert.equal(first.counts.materialized, 1)
  const rel = `skills/${a.id}.md`; const abs = path.join(outDir, rel)
  const contentAfterFirst = fs.readFileSync(abs, 'utf8'); const mtimeAfterFirst = fs.statSync(abs).mtimeMs
  const persisted = new ProposalPipeline({ file })
  assert.equal(persisted.get(a.id).materialized.at, 5000); assert.equal(persisted.get(a.id).materialized.path, rel); assert.equal(persisted.get(a.id).applied, false)
  assert.equal(persisted.get(b.id).status, 'pending_review'); assert.equal(persisted.get(b.id).materialized, undefined)

  const second = materializeAccepted(new ProposalPipeline({ file }), { outDir, now: 9000 })
  assert.equal(second.counts.materialized, 0); assert.equal(second.counts.alreadyMaterialized, 1); assert.equal(second.items.length, 1)
  assert.equal(second.items[0].action, 'already-materialized'); assert.equal(second.items[0].path, rel)
  assert.equal(fs.readFileSync(abs, 'utf8'), contentAfterFirst, 'existing artifact content must not change')
  assert.equal(fs.statSync(abs).mtimeMs, mtimeAfterFirst, 'existing artifact must not be rewritten')
  const reopened = new ProposalPipeline({ file })
  assert.equal(reopened.get(a.id).materialized.at, 5000, 'rerun must not overwrite materialization metadata')
  assert.equal(reopened.get(a.id).applied, false)
  assert.deepEqual(fs.readdirSync(path.join(outDir, 'skills')), [`${a.id}.md`], 'no duplicate files')
})

test('existing identical file without metadata is adopted (present, not rewritten); differing file is a conflict and left untouched', (t) => {
  const dir = tmpDir(t); const outDir = path.join(dir, 'staged')
  const base = { kind: 'skill-draft', status: 'accepted', applied: false, category: 'tool-misuse', title: 'skill: tool-misuse — retry', evidence: ['ev:1'], targetVersion: 'v1', reviewedBy: 'bob', reviewedAt: 10, reviewNote: '', draft: { notes: 'draft only', steps: ['a', 'b'] } }
  const p1 = { ...base, id: 'prop_identical' }
  const created = materializeAccepted([p1], { outDir, now: 7000 })
  assert.equal(created.items[0].action, 'materialized'); assert.equal(p1.applied, false); assert.equal(p1.materialized.at, 7000)
  const abs = path.join(outDir, 'skills', 'prop_identical.md'); const content = fs.readFileSync(abs, 'utf8'); const mtime = fs.statSync(abs).mtimeMs
  const p1Fresh = { ...base, id: 'prop_identical' } // no materialized metadata (e.g. crash before metadata save)
  const adopted = materializeAccepted([p1Fresh], { outDir, now: 7000 })
  assert.equal(adopted.items[0].action, 'present'); assert.equal(adopted.counts.present, 1); assert.equal(adopted.counts.materialized, 0)
  assert.equal(p1Fresh.materialized.at, 7000); assert.equal(p1Fresh.materialized.sha256, p1.materialized.sha256); assert.equal(p1Fresh.applied, false)
  assert.equal(fs.readFileSync(abs, 'utf8'), content); assert.equal(fs.statSync(abs).mtimeMs, mtime)

  const p2 = { ...base, id: 'prop_conflict', title: 'a different title' }
  const conflictAbs = path.join(outDir, 'skills', 'prop_conflict.md'); fs.writeFileSync(conflictAbs, 'human edited draft\n', 'utf8')
  const conflicted = materializeAccepted([p2], { outDir, now: 8000 })
  assert.equal(conflicted.items[0].action, 'conflict'); assert.equal(conflicted.counts.conflict, 1)
  assert.equal(p2.materialized, undefined, 'conflict must not mark the proposal as materialized'); assert.equal(p2.applied, false)
  assert.equal(fs.readFileSync(conflictAbs, 'utf8'), 'human edited draft\n', 'existing differing file must be preserved')
  assert.match(conflicted.items[0].existingSha256, /^[0-9a-f]{64}$/); assert.match(conflicted.items[0].expectedSha256, /^[0-9a-f]{64}$/)
  assert.notEqual(conflicted.items[0].existingSha256, conflicted.items[0].expectedSha256)
})

test('unsafe ids and unsupported kinds are skipped without writing outside outDir', (t) => {
  const dir = tmpDir(t); const outDir = path.join(dir, 'nested', 'staged')
  const evil = { id: '../../escape', kind: 'skill-draft', status: 'accepted', applied: false, title: 'x', draft: {} }
  const weird = { id: 'prop_weird', kind: 'mystery-kind', status: 'accepted', applied: false, title: 'x', draft: {} }
  const result = materializeAccepted([evil, weird], { outDir, now: 1000 })
  assert.deepEqual(result.items.map((i) => i.action), ['unsafe-id', 'unsupported-kind'])
  assert.equal(result.counts.unsafeId, 1); assert.equal(result.counts.unsupportedKind, 1)
  assert.equal(evil.materialized, undefined); assert.equal(evil.applied, false); assert.ok(!fs.existsSync(path.join(dir, 'escape.md'))); assert.ok(!fs.existsSync(path.join(dir, 'nested', 'escape.md')))
  assert.ok(!fs.existsSync(outDir), 'nothing should be created for skipped records')
})

test('CLI materializes from --data-dir / --file, is idempotent, and exits 0 when there is nothing accepted', (t) => {
  const dir = tmpDir(t); const dataDir = path.join(dir, 'data'); const file = path.join(dataDir, 'learning', 'proposals.json'); const outDir = path.join(dir, 'cli-out')
  const writer = new ProposalPipeline({ file, clock: () => 100 })
  const a = writer.recordFailure({ reason: 'policy denied forbidden target', evidence: [{ ref: 'ev:1' }], targetVersion: 'policy@2' }).proposal
  writer.review(a.id, { decision: 'accept', reviewer: 'carol', note: 'add rule' })
  const cli = path.join(root, 'scripts', 'materialize-proposals.mjs')
  const run = (argv) => spawnSync(process.execPath, [cli, ...argv], { encoding: 'utf8', windowsHide: true })
  const diag = (r) => (r.error ? `${r.error.code}: ${r.error.message}` : r.stderr || r.stdout || '')
  const first = run(['--data-dir', dataDir, '--out', outDir])
  if (first.error?.code === 'EPERM') { t.skip('child process spawn is blocked by this sandbox (EPERM); the CLI is exercised outside the sandbox'); return }
  assert.equal(first.status, 0, diag(first)); assert.match(first.stdout, new RegExp(a.id)); assert.match(first.stdout, /materialized=1/); assert.match(first.stdout, /applied=false/)
  assert.ok(fs.existsSync(path.join(outDir, 'policy', `${a.id}.md`)))
  const after = new ProposalPipeline({ file }); assert.equal(after.get(a.id).applied, false); assert.ok(Number.isFinite(after.get(a.id).materialized.at)); assert.equal(after.get(a.id).materialized.path, `policy/${a.id}.md`)
  const second = run(['--file', file, '--out', outDir])
  assert.equal(second.status, 0, diag(second)); assert.match(second.stdout, /already-materialized/); assert.match(second.stdout, /materialized=0/); assert.match(second.stdout, /already=1/)
  const pendingFile = path.join(dir, 'pending-only', 'proposals.json'); fs.mkdirSync(path.dirname(pendingFile), { recursive: true })
  new ProposalPipeline({ file: pendingFile, clock: () => 1 }).recordFailure({ reason: 'context truncated' })
  const pendingOut = path.join(dir, 'pending-out')
  const third = run(['--file', pendingFile, '--out', pendingOut])
  assert.equal(third.status, 0, diag(third)); assert.match(third.stdout, /materialized=0/); assert.match(third.stdout, /skippedPending=1/); assert.ok(!fs.existsSync(pendingOut))
  const missing = run(['--data-dir', path.join(dir, 'does-not-exist')])
  assert.equal(missing.status, 0, diag(missing)); assert.match(missing.stdout, /nothing to materialize/)
  assert.equal(run([]).status, 1); assert.equal(run(['--file', file]).status, 1)
})
