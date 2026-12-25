// SPDX-License-Identifier: MIT
// ADR-0085 wiring: cairnline_proposals.materialize stages accepted proposals as
// files without applying them; cairnline_dashboard exposes review queues; the
// memory tool can recall unscoped approved records and review pending ones.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { apply } from '../src/index.js'

class FakeCtx {
  constructor() { this.listeners = new Map(); this.effects = []; this.tools = { registered: [], register: (tool) => { this.tools.registered.push(tool); return () => {} }, getAll() { return this.tools.registered } } }
  effect(fn) { const d = fn(); if (typeof d === 'function') this.effects.push(d); return d }
  dispose() { for (const d of this.effects.splice(0).reverse()) { try { d() } catch {} } }
  on(event, fn) { if (!this.listeners.has(event)) this.listeners.set(event, []); this.listeners.get(event).push(fn); return () => {} }
  get() { return undefined }
  tool(name) { const t = this.tools.registered.find((x) => x.name === name); assert.ok(t, `missing tool ${name}`); return t }
}
const temp = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cairnline-review-wiring-')); t.after(() => { try { fs.rmSync(d, { recursive: true, force: true }) } catch {} }); return d }
// Use the deterministic hash embedder here: these tests exercise tool wiring,
// not neural embeddings, and loading ONNX Runtime in parallel test workers made
// this file intermittently hang under the full suite.
const configFor = (dir) => ({ dataDir: dir, preset: 'full', context: { progressiveTools: false }, policy: { ssrfResolveDns: false }, memory: { embedding: { provider: 'hash' } } })

test('cairnline_proposals materialize stages accepted drafts as files and never applies them', async (t) => {
  const dir = temp(t); const ctx = new FakeCtx(); apply(ctx, configFor(dir))
  try {
    const tool = ctx.tool('cairnline_proposals')
    const recorded = JSON.parse((await tool.execute({ action: 'record', reason: 'evaluator verdict failed on acceptance check', source: 'evaluator', evidence: ['evals/reports/x.json#L1'], targetVersion: '0.4.0-alpha.0' }, {})).summary)
    assert.equal(recorded.status, 'pending_review'); assert.equal(recorded.applied, false)
    const accepted = JSON.parse((await tool.execute({ action: 'review', id: recorded.proposalId, decision: 'accept', reviewer: 'alice', note: 'ok to stage' }, {})).summary)
    assert.equal(accepted.status, 'accepted'); assert.equal(accepted.applied, false)

    assert.throws(() => tool.execute({ action: 'materialize' }, {}), /requires outDir/)
    const first = JSON.parse((await tool.execute({ action: 'materialize', outDir: 'materialized-out' }, {})).summary)
    assert.equal(first.applied, false); assert.equal(first.counts.materialized, 1); assert.equal(first.outDir, path.join(dir, 'materialized-out'))
    const item = first.items.find((x) => x.id === recorded.proposalId); assert.ok(item && item.action === 'materialized'); const stagedFile = path.join(item.outDir, item.path); assert.ok(fs.existsSync(stagedFile), 'staged file exists on disk'); assert.ok(stagedFile.startsWith(path.join(dir, 'materialized-out')))

    const second = JSON.parse((await tool.execute({ action: 'materialize', outDir: 'materialized-out' }, {})).summary)
    assert.equal(second.counts.materialized, 0); assert.equal(second.counts.alreadyMaterialized, 1)
    const listed = JSON.parse((await tool.execute({ action: 'get', id: recorded.proposalId }, {})).summary)
    assert.equal(listed.applied, false, 'materialize must never flip applied')
  } finally { ctx.dispose() }
})

test('dashboard tool exposes pending proposals and pending global memory for review', async (t) => {
  const dir = temp(t); const ctx = new FakeCtx(); apply(ctx, configFor(dir))
  try {
    const proposals = ctx.tool('cairnline_proposals'); const memory = ctx.tool('cairnline_memory')
    const recorded = JSON.parse((await proposals.execute({ action: 'record', reason: 'worker errored during evaluation', source: 'worker' }, {})).summary)
    const pendingMem = JSON.parse((await memory.execute({ action: 'remember', scope: 'global', kind: 'semantic', content: 'Prefer small, reviewable pull requests' }, {})).summary)
    assert.equal(pendingMem.status, 'pending_review')

    const state = JSON.parse((await ctx.tool('cairnline_dashboard').execute({}, {})).summary)
    assert.ok(state.pendingProposals.some((p) => p.id === recorded.proposalId))
    assert.ok(state.pendingMemory.some((m) => m.id === pendingMem.id))
  } finally { ctx.dispose() }
})

test('memory tool: unscoped recall finds approved records, review only promotes pending globals', async (t) => {
  const dir = temp(t); const ctx = new FakeCtx(); apply(ctx, configFor(dir))
  try {
    const memory = ctx.tool('cairnline_memory')
    const proj = JSON.parse((await memory.execute({ action: 'remember', scope: 'project', kind: 'semantic', content: 'Deploy target is the staging cluster in eu-west' }, {})).summary)
    const global = JSON.parse((await memory.execute({ action: 'remember', scope: 'global', kind: 'semantic', content: 'Release notes must mention migrations' }, {})).summary)
    assert.equal(global.status, 'pending_review')

    const unscoped = JSON.parse((await memory.execute({ action: 'recall', query: 'staging cluster deploy target' }, {})).summary)
    assert.ok(unscoped.some((r) => r.id === proj.id), 'unscoped recall returns approved project record')
    assert.ok(!unscoped.some((r) => r.id === global.id), 'pending global memory hidden from recall')

    const reviewed = JSON.parse((await memory.execute({ action: 'review', id: global.id, approved: true }, {})).summary)
    assert.equal(reviewed.status, 'approved')
    const after = JSON.parse((await memory.execute({ action: 'recall', query: 'release notes migrations' }, {})).summary)
    assert.ok(after.some((r) => r.id === global.id))
    await assert.rejects(() => memory.execute({ action: 'review', id: proj.id, approved: false }, {}), (err) => err.code === 'MEMORY_NOT_PENDING')
  } finally { ctx.dispose() }
})

test('cairnline_proposals changeset stages an accepted proposal as an isolated local git branch, patch and PR body', async (t) => {
  const dir = temp(t); const ctx = new FakeCtx(); apply(ctx, configFor(dir))
  try {
    const tool = ctx.tool('cairnline_proposals')
    const recorded = JSON.parse((await tool.execute({ action: 'record', reason: 'evaluator verdict failed on acceptance check', source: 'evaluator', evidence: ['evals/reports/x.json#L1'], targetVersion: '0.4.0-alpha.0' }, {})).summary)
    await tool.execute({ action: 'review', id: recorded.proposalId, decision: 'accept', reviewer: 'alice', note: 'ok to stage' }, {})
    const r = JSON.parse((await tool.execute({ action: 'changeset', outDir: 'changesets' }, {})).summary)
    assert.equal(r.applied, false); assert.equal(r.pushed, false); assert.equal(r.counts.created, 1)
    const item = r.items.find((x) => x.id === recorded.proposalId); assert.ok(item && item.status === 'created'); assert.ok(item.branch && item.branch.startsWith('cairnline/proposal/')); assert.match(item.commit, /^[0-9a-f]{40}$/)
    assert.ok(fs.existsSync(item.patchPath), 'patch file exists'); assert.ok(fs.existsSync(item.prBodyPath), 'PR body exists')
    const body = fs.readFileSync(item.prBodyPath, 'utf8'); assert.match(body, /alice/); assert.match(body, /applied=false|applied.*false/i)
    const again = JSON.parse((await tool.execute({ action: 'changeset', outDir: 'changesets' }, {})).summary)
    assert.equal(again.counts.created, 0); assert.equal(again.counts.alreadyCreated, 1)
    const listed = JSON.parse((await tool.execute({ action: 'get', id: recorded.proposalId }, {})).summary); assert.equal(listed.applied, false)
  } finally { ctx.dispose() }
})
