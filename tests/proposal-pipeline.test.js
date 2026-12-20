// SPDX-License-Identifier: MIT
// ADR-0069: failure -> proposal pipeline tests.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ProposalPipeline, classifyFailure, proposalKindFor, FAILURE_CATEGORIES } from '../src/learning/proposals.js'

test('classifyFailure maps reason/category to the M4 taxonomy and proposal kind', () => {
  assert.equal(classifyFailure({ reason: 'acceptance requirement not met' }), 'spec-misunderstanding'); assert.equal(classifyFailure({ reason: 'tool CLI exit code 127' }), 'tool-misuse'); assert.equal(classifyFailure({ reason: 'context truncated after compaction' }), 'context-loss'); assert.equal(classifyFailure({ reason: 'policy denied SSRF target' }), 'policy-block'); assert.equal(classifyFailure({ reason: 'evaluator verdict ambiguous' }), 'eval-ambiguity'); assert.equal(classifyFailure({ reason: 'random failure' }), 'unknown'); assert.equal(classifyFailure({ reason: 'x', category: 'plan-defect' }), 'plan-defect')
  assert.equal(proposalKindFor('spec-misunderstanding'), 'eval-case'); assert.equal(proposalKindFor('tool-misuse'), 'skill-draft'); assert.equal(proposalKindFor('policy-block'), 'policy-rule'); assert.equal(proposalKindFor('context-loss'), 'context-adjustment'); assert.ok(FAILURE_CATEGORIES.includes('eval-ambiguity'))
})

test('recordFailure creates pending-review draft with evidence/target version and never auto-applies', () => {
  const pipe = new ProposalPipeline({ clock: () => 1234 }); const r = pipe.recordFailure({ source: 'eval', missionId: 'm1', taskId: 't1', attemptId: 'a1', reason: 'tool exit code 127: command not found', evidence: [{ hash: 'sha256:abc', ref: 'attempt:a1' }], targetVersion: 'worker@1.2.3' }); assert.equal(r.failure.category, 'tool-misuse'); assert.equal(r.proposal.kind, 'skill-draft'); assert.equal(r.proposal.status, 'pending_review'); assert.equal(r.proposal.applied, false); assert.deepEqual(r.proposal.evidence, [{ hash: 'sha256:abc', ref: 'attempt:a1' }]); assert.equal(r.proposal.targetVersion, 'worker@1.2.3'); assert.ok(Array.isArray(r.proposal.draft.steps)); assert.equal(pipe.status().autoApplied, 0)
  const pol = pipe.recordFailure({ reason: 'policy denied forbidden target', source: 'runtime' }); assert.equal(pol.proposal.kind, 'policy-rule'); assert.equal(pol.proposal.draft.rule.effect, 'ask')
})

test('human review accepts/rejects explicitly, forbids double review, and persists to disk', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cairnline-proposals-')); try {
    const file = path.join(dir, 'proposals.json'); let now = 100; const pipe = new ProposalPipeline({ file, clock: () => now }); const a = pipe.recordFailure({ reason: 'context loss after compaction', evidence: ['trace:1'] }); const b = pipe.recordFailure({ reason: 'tool misuse' })
    now = 200; const accepted = pipe.review(a.proposal.id, { decision: 'accept', reviewer: 'alice', note: 'add regression case' }); assert.equal(accepted.status, 'accepted'); assert.equal(accepted.reviewedBy, 'alice'); assert.equal(accepted.reviewNote, 'add regression case'); assert.equal(accepted.applied, false)
    const rejected = pipe.review(b.proposal.id, { decision: 'reject', reviewer: 'bob', note: 'duplicate' }); assert.equal(rejected.status, 'rejected'); assert.throws(() => pipe.review(a.proposal.id, { decision: 'accept' }), (e) => e.code === 'PROPOSAL_NOT_PENDING'); assert.throws(() => pipe.review(b.proposal.id, { decision: 'maybe' }), (e) => e.code === 'PROPOSAL_INVALID_DECISION'); assert.equal(pipe.review('missing', { decision: 'accept' }), null)
    const reopened = new ProposalPipeline({ file, clock: () => now }); assert.equal(reopened.status().failures, 2); assert.equal(reopened.status().proposals, 2); assert.equal(reopened.status().byStatus.accepted, 1); assert.equal(reopened.status().byStatus.rejected, 1); assert.equal(reopened.get(a.proposal.id).status, 'accepted'); assert.equal(reopened.list({ status: 'accepted' }).length, 1)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})
