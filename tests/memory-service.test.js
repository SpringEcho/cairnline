// SPDX-License-Identifier: MIT
// ADR-0068: MemoryService seam tests.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MemoryService, MEMORY_SENSITIVE_CODE, containsSensitive } from '../src/memory/memory-service.js'
import { LocalHashEmbedding, cosineSimilarity, tokenize, ExternalEmbeddingAdapter, createEmbeddingService } from '../src/memory/embeddings.js'
import { MemcoreBridge } from '../src/memory/memcore-bridge.js'

const tmpDir = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cairnline-memory-')); t.after(() => { try { fs.rmSync(d, { recursive: true, force: true }) } catch {} }); return d }

test('remember/recall hybrid with scope filter, refs/source, durable reopen', async (t) => {
  const dir = tmpDir(t); const file = path.join(dir, 'records.json'); let now = 1000000; const m = new MemoryService({ file, clock: () => now })
  const a = await m.remember({ scope: 'project', kind: 'semantic', content: 'QEMU microVM container runtime uses Alpine Linux and TCG acceleration', refs: ['docs/adr/0056.md'], source: 'test', importance: 0.9, topic: 'container' }); assert.equal(a.duplicate, false); assert.equal(a.record.status, 'approved')
  await m.remember({ scope: 'mission', kind: 'episodic', content: 'The mission repaired shared.txt by resolving the merge conflict', refs: ['attempt:1'], source: 'test' })
  const hits = await m.recall('how does QEMU container runtime work', { scope: 'project', maxItems: 3 }); assert.equal(hits.length, 1); assert.equal(hits[0].id, a.record.id); assert.ok(hits[0].score > 0); assert.deepEqual(hits[0].refs, ['docs/adr/0056.md']); assert.equal(hits[0].source, 'test'); assert.deepEqual(Object.keys(hits[0].components).sort(), ['importance', 'lexical', 'recency', 'vector'])
  const zh = await m.recall('共享文件 合并冲突 修复', { scope: 'mission' }); assert.equal(zh.length, 1); assert.match(zh[0].content, /shared\.txt/)
  const reopened = new MemoryService({ file, clock: () => now }); assert.equal(reopened.status().records, 2); assert.equal((await reopened.recall('Alpine TCG', { scope: 'project' }))[0].id, a.record.id); assert.ok(reopened.status().byScope.project === 1 && reopened.status().byScope.mission === 1)
})

test('sensitive content/summary is rejected and audit never stores the secret content', async (t) => {
  const dir = tmpDir(t); const file = path.join(dir, 'records.json'); const m = new MemoryService({ file, clock: () => 500 })
  for (const bad of ['my key is sk-abcdefghijklmnopqrstuvwxyz123456', 'password=SuperSecret123!', 'Authorization: Bearer abcdefghijklmnop.qrstuvwxyz', '-----BEGIN PRIVATE KEY-----\nabc']) { assert.equal(containsSensitive(bad), true); await assert.rejects(() => m.remember({ scope: 'mission', content: bad }), (e) => e.code === MEMORY_SENSITIVE_CODE) }
  await assert.rejects(() => m.remember({ scope: 'mission', content: 'normal content', summary: 'token=ghp_abcdefghijklmnopqrstuvwxyz012345' }), (e) => e.code === MEMORY_SENSITIVE_CODE)
  assert.equal(m.status().records, 0); const audit = fs.readFileSync(m.auditFile, 'utf8'); assert.match(audit, /reject-sensitive/); assert.ok(!audit.includes('SuperSecret123')); assert.ok(!audit.includes('PRIVATE KEY'))
})

test('dedupe exact/near, topic conflicts coexist, global scope requires review', async (t) => {
  const dir = tmpDir(t); const m = new MemoryService({ file: path.join(dir, 'records.json'), clock: () => 1000 })
  const a = await m.remember({ scope: 'project', kind: 'semantic', content: 'Deploy uses the blue environment slot', approved: true }); const exact = await m.remember({ scope: 'project', kind: 'semantic', content: '  deploy uses the BLUE environment slot ', approved: true }); assert.equal(exact.duplicate, true); assert.equal(exact.record.id, a.record.id); assert.equal(exact.duplicateReason, 'exact-hash')
  const near = await m.remember({ scope: 'project', kind: 'semantic', content: 'Deploy uses the blue environment slot', approved: true }); assert.equal(near.duplicate, true)
  const c1 = await m.remember({ scope: 'project', kind: 'semantic', content: 'The API port is 8080', topic: 'api-port' }); const c2 = await m.remember({ scope: 'project', kind: 'semantic', content: 'The API port is 9090', topic: 'api-port' }); assert.equal(c2.duplicate, false); assert.ok(c2.record.conflictsWith.includes(c1.record.id)); const both = await m.recall('api port', { scope: 'project', maxItems: 10 }); assert.equal(both.filter((r) => r.topic === 'api-port').length, 2)
  const g = await m.remember({ scope: 'global', content: 'Prefer small pull requests' }); assert.equal(g.record.status, 'pending_review'); assert.equal((await m.recall('small pull requests', { scope: 'global' })).length, 0); const reviewed = m.review(g.record.id, { approved: true }); assert.equal(reviewed.status, 'approved'); assert.equal((await m.recall('small pull requests', { scope: 'global' })).length, 1)
  await assert.rejects(() => m.remember({ scope: 'bogus', content: 'x' }), /invalid memory scope/)
})

test('TTL expiry, audited forget without content, consolidate merges duplicates/removes expired; embedding adapters work', async (t) => {
  const dir = tmpDir(t); let now = 1000; const m = new MemoryService({ file: path.join(dir, 'records.json'), clock: () => now }); await m.remember({ scope: 'mission', content: 'ephemeral secret-free note', expiresAt: 1500 }); await m.remember({ scope: 'mission', content: 'durable note about worktree isolation' }); await m.remember({ scope: 'mission', content: 'durable note about worktree isolation' }); assert.equal(m.status().records, 2)
  now = 2000; const live = await m.recall('ephemeral', { scope: 'mission', maxItems: 10 }); assert.ok(!live.some((r) => r.content.includes('ephemeral'))); assert.ok(live.some((r) => r.content.includes('durable note'))); const f = m.forget({ scope: 'mission', reason: 'user-requested' }); assert.equal(f.removed, 2); const audit = fs.readFileSync(m.auditFile, 'utf8'); assert.match(audit, /user-requested/); assert.ok(!audit.includes('durable note about worktree isolation')); assert.equal(m.status().records, 0)
  const m2 = new MemoryService({ file: path.join(dir, 'consolidate.json'), clock: () => now }); await m2.remember({ scope: 'project', content: 'cache invalidation uses versioned keys' }); await m2.remember({ scope: 'project', content: 'cache invalidation uses versioned keys' }); await m2.remember({ scope: 'project', content: 'temporary entry', expiresAt: 1200 }); await m2.records.push({ ...m2.records[0], id: 'mem_dup_manual', refs: ['extra'] }); const c = await m2.consolidate({ scope: 'project' }); assert.equal(c.removedExpired, 1); assert.ok(c.mergedDuplicates >= 1); assert.ok(m2.records.some((r) => r.refs.includes('extra')))
  const local = new LocalHashEmbedding({ dimensions: 64 }); const v1 = local.embed('QEMU container isolation'); const v2 = local.embed('QEMU container isolation'); assert.equal(v1.length, 64); assert.equal(cosineSimilarity(v1, v2), 1); assert.ok(tokenize('中文 test').length > 0)
  const seen = []; const ext = new ExternalEmbeddingAdapter({ baseUrl: 'http://example.test/v1', model: 'embed-test', apiKey: 'k', fetchImpl: async (url, init) => { seen.push({ url, init }); return { ok: true, status: 200, text: async () => JSON.stringify({ data: [{ index: 0, embedding: [0.1, 0.2] }] }) } } }); assert.deepEqual(await ext.embed('hello'), [0.1, 0.2]); assert.equal(seen[0].url, 'http://example.test/v1/embeddings'); assert.equal(seen[0].init.headers.authorization, 'Bearer k')
  const svc = createEmbeddingService({ provider: 'local', local }); assert.equal((await svc.embed('x')).length, 64)
})

test('MemcoreBridge exports approved records read-only as JSONL and refuses sensitive manual records', async (t) => {
  const dir = tmpDir(t); const m = new MemoryService({ file: path.join(dir, 'records.json'), clock: () => 1000 }); await m.remember({ scope: 'project', content: 'Use blue-green deployments with health checks', refs: ['doc:deploy'] }); await m.remember({ scope: 'global', content: 'pending global preference' }); const out = path.join(dir, 'memcore-export.jsonl'); const bridge = new MemcoreBridge({ memoryService: m, file: out }); const r = bridge.exportReadOnly({ file: out }); assert.equal(r.count, 1); const lines = fs.readFileSync(out, 'utf8').trim().split('\n').map((l) => JSON.parse(l)); assert.equal(lines.length, 1); assert.equal(lines[0].type, 'cairnline.memory.export.v1'); assert.equal(lines[0].readOnly, true); assert.equal(lines[0].record.content, 'Use blue-green deployments with health checks'); assert.deepEqual(lines[0].record.refs, ['doc:deploy']); assert.ok(!lines.some((l) => l.record.status === 'pending_review'))
  m.records.push({ ...m.records[0], id: 'mem_manual_secret', content: 'AKIAABCDEFGHIJKLMNOP' }); assert.throws(() => bridge.exportReadOnly({ file: out }), (e) => e.code === MEMORY_SENSITIVE_CODE)
})

test('MemcoreBridge recall is read-only CLI query with explicit unavailable/failed diagnostics', () => {
  const m = new MemoryService(); const bridge = new MemcoreBridge({ memoryService: m }); assert.equal(bridge.recall('qemu', { cliPath: null }).code, 'MEMCORE_UNAVAILABLE')
  let seen = null; const ok = bridge.recall('qemu 容器', { cliPath: 'C:/fake/memcore-cli.mjs', k: 3, execImpl: (exe, args) => { seen = args; return { status: 0, stdout: '1. result\n' } } }); assert.equal(ok.ok, true); assert.equal(ok.readOnly, true); assert.equal(ok.k, 3); assert.ok(seen.includes('search') && seen.includes('--k') && seen[seen.length - 1] === '3'); assert.equal(bridge.recall('x', { cliPath: 'C:/fake.mjs', execImpl: () => ({ status: 2, stderr: 'boom' }) }).code, 'MEMCORE_QUERY_FAILED')
})
