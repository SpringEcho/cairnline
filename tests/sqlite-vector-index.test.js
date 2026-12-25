// SPDX-License-Identifier: MIT
// ADR-0089: SQLite persistent vector index + MemoryService integration tests.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { SqliteVectorIndex } from '../src/memory/sqlite-vector-index.js'
import { SqliteMemoryIndex } from '../src/memory/sqlite-memory-index.js'
import { MemoryService } from '../src/memory/memory-service.js'
import { LocalHashEmbedding, cosineSimilarity } from '../src/memory/embeddings.js'

const dirOf = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cairnline-vidx-')); t.after(() => { try { fs.rmSync(d, { recursive: true, force: true }) } catch {} }); return d }
const approx = (actual, expected, eps = 1e-5) => assert.ok(Math.abs(actual - expected) <= eps, `expected ${actual} ≈ ${expected} (±${eps})`)
const round4 = (v) => Math.round(v * 10000) / 10000
// Deterministic embedder wrapper: counts passage/query/embed calls and delegates to LocalHashEmbedding.
// `name` and `dimensions` stay identical across instances so only the call counters differ per reopen.
const countingEmbedder = (base, counters) => ({
  name: base.name, dimensions: base.dimensions,
  embed: async (text) => { counters.embed++; return base.embed(text) },
  embedPassage: async (text) => { counters.passage++; return base.embed(text) },
  embedQuery: async (text) => { counters.query++; return base.embed(text) },
})
const freshCounters = () => ({ passage: 0, query: 0, embed: 0 })

test('(a) persists Float32 BLOBs: upsert → close → reopen → get/getMany/search with exact cosine score', (t) => {
  const dir = dirOf(t); const dbPath = path.join(dir, 'vectors.sqlite')
  const idx = new SqliteVectorIndex({ dbPath, modelKey: 'unit-model', dim: 3 })
  idx.upsert('a', { scope: 'project', kind: 'semantic', vector: [1, 0, 0], updatedAt: 111 })
  assert.equal(idx.upsert('b', { scope: 'project', kind: 'semantic', vector: [0.6, 0.8, 0], updatedAt: 222 }), true)
  idx.upsert('c', { scope: 'mission', kind: 'episodic', vector: new Float32Array([0, 1, 0]), updatedAt: 333 })
  const got = idx.get('a'); assert.ok(got instanceof Float32Array); assert.deepEqual(Array.from(got), [1, 0, 0])
  const many = idx.getMany(['a', 'c', 'missing']); assert.ok(many instanceof Map); assert.equal(many.size, 2); assert.ok(many.get('c') instanceof Float32Array); assert.deepEqual(Array.from(many.get('c')), [0, 1, 0])
  let st = idx.status(); assert.equal(st.count, 3); assert.equal(st.dim, 3); assert.equal(st.modelKey, 'unit-model'); assert.equal(st.storedModelKey, 'unit-model'); assert.equal(st.storedDim, 3); assert.equal(st.stale, false); assert.equal(st.engine, 'sqlite-blob-cosine'); assert.deepEqual(st.dims, { 3: 3 }); assert.equal(st.maxUpdatedAt, 333)
  idx.close(); idx.close() // idempotent
  const reopened = new SqliteVectorIndex({ dbPath })
  assert.ok(reopened.get('a') instanceof Float32Array); assert.deepEqual(Array.from(reopened.get('a')), [1, 0, 0])
  assert.deepEqual(Array.from(reopened.get('b')), Array.from(new Float32Array([0.6, 0.8, 0])))
  assert.equal(reopened.get('missing'), null)
  const hits = reopened.search([1, 0, 0], { limit: 10 })
  assert.deepEqual(hits.map((h) => h.id), ['a', 'b', 'c'])
  assert.deepEqual(Object.keys(hits[0]).sort(), ['id', 'score'])
  approx(hits[0].score, 1, 0); approx(hits[1].score, 0.6, 1e-6); approx(hits[2].score, 0, 1e-6)
  const st2 = reopened.status(); assert.equal(st2.count, 3); assert.equal(st2.dim, 3); assert.equal(st2.modelKey, 'unit-model'); assert.equal(st2.stale, false)
  const removed = reopened.reset({ modelKey: 'unit-model', dim: 2 }); assert.equal(removed, 3); assert.equal(reopened.count(), 0); assert.equal(reopened.status().dim, 2); assert.equal(reopened.status().storedDim, 2)
  reopened.close()
})

test('(a2) sync() mirrors records: removes orphan vectors, updates scope/kind, and stores records that carry vectors', (t) => {
  const dir = dirOf(t); const idx = new SqliteVectorIndex({ dbPath: path.join(dir, 'v.sqlite') })
  idx.upsert('a', { scope: 'project', kind: 'semantic', vector: [1, 0], updatedAt: 10 })
  idx.upsert('b', { scope: 'project', kind: 'semantic', vector: [0, 1], updatedAt: 10 })
  idx.upsert('c', { scope: 'mission', kind: 'episodic', vector: [1, 1], updatedAt: 10 })
  assert.equal(idx.status().dim, 2)
  const n = idx.sync([{ id: 'a', scope: 'global', kind: 'procedural' }, { id: 'b', scope: 'project', kind: 'semantic' }, { id: 'd', scope: 'project', kind: 'semantic' }])
  assert.equal(n, 2); assert.equal(idx.get('c'), null); assert.equal(idx.get('d'), null); assert.deepEqual(Array.from(idx.get('a')), [1, 0])
  assert.deepEqual(idx.search([1, 0], { scope: 'global', limit: 10 }).map((h) => h.id), ['a'], 'scope mirrored from record')
  assert.deepEqual(idx.search([1, 0], { kinds: ['procedural'], limit: 10 }).map((h) => h.id), ['a'], 'kind mirrored from record')
  assert.deepEqual(idx.search([1, 0], { kinds: ['episodic'], limit: 10 }), [], 'dropped orphan no longer searchable')
  idx.sync([]); assert.equal(idx.count(), 0)
  // records carrying vectors re-seed the table (rebuild path)
  idx.sync([{ id: 'x', scope: 'project', kind: 'semantic', vector: [0, 1] }, { id: 'y', scope: 'project', kind: 'semantic', vector: [1, 0, 0] }])
  assert.equal(idx.count(), 1, 'a vector whose dim mismatches the active dim is skipped, not stored')
  assert.deepEqual(Array.from(idx.get('x')), [0, 1]); assert.equal(idx.get('y'), null); assert.equal(idx.status().dim, 2)
  idx.close()
})

test('(b) MemoryService persists passage vectors across restart: recall reuses them without calling the passage embedder', async (t) => {
  const dir = dirOf(t); const dbPath = path.join(dir, 'memory.sqlite'); const ftsPath = path.join(dir, 'fts.sqlite'); const file = path.join(dir, 'records.json')
  const base = new LocalHashEmbedding({ dimensions: 128 })
  const c1 = freshCounters(); const vi1 = new SqliteVectorIndex({ dbPath }); const fts1 = new SqliteMemoryIndex({ dbPath: ftsPath })
  const m1 = new MemoryService({ file, embedder: countingEmbedder(base, c1), index: fts1, vectorIndex: vi1, clock: () => 1000 })
  assert.equal(m1.vectorIndex, vi1); assert.equal(new MemoryService({ index: fts1 }).vectorIndex, null, 'FTS-only index is not mistaken for a vector index')
  const a = await m1.remember({ scope: 'project', kind: 'semantic', content: 'QEMU microVM container runtime uses Alpine Linux and TCG acceleration' })
  const b = await m1.remember({ scope: 'project', kind: 'semantic', content: 'SQLite WAL keeps the ledger projection durable across restarts' })
  const c = await m1.remember({ scope: 'mission', kind: 'episodic', content: 'banana bread recipe with butter and sugar' })
  assert.equal(c1.passage, 3, 'one passage embedding per new record; existing records are read from the vector index')
  assert.equal(vi1.count(), 3); assert.ok(vi1.get(a.record.id) instanceof Float32Array); assert.equal(vi1.get(b.record.id).length, 128)
  assert.equal(a.duplicate, false); assert.equal(b.duplicate, false); assert.equal(c.duplicate, false)
  vi1.close(); fts1.close()

  // Restart: fresh objects, cold in-memory caches.
  const c2 = freshCounters(); const vi2 = new SqliteVectorIndex({ dbPath }); const fts2 = new SqliteMemoryIndex({ dbPath: ftsPath })
  const m2 = new MemoryService({ file, embedder: countingEmbedder(base, c2), index: fts2, vectorIndex: vi2, clock: () => 2000 })
  assert.equal(c2.passage, 0, 'opening the service must not re-embed records'); assert.equal(c2.query, 0); assert.equal(c2.embed, 0)
  const hits = await m2.recall('QEMU microVM container runtime', { scope: 'project', maxItems: 3 })
  assert.equal(hits[0].id, a.record.id)
  assert.equal(c2.query, 1); assert.equal(c2.passage, 0, 'recall read persisted vectors instead of re-embedding passages'); assert.equal(c2.embed, 0)
  const expectedSim = cosineSimilarity(base.embed('QEMU microVM container runtime'), base.embed(`${a.record.content}\n${a.record.summary}`))
  assert.equal(hits[0].components.vector, round4(expectedSim), 'score equals the fresh cosine between query and passage vectors')
  assert.ok(hits[0].components.vector > 0.5 && hits[0].components.vector <= 1, 'persisted score is a sane cosine in (0.5, 1]')
  const again = await m2.recall('banana bread with butter', { scope: 'mission', maxItems: 3 })
  assert.equal(again[0].id, c.record.id); assert.equal(c2.passage, 0); assert.equal(c2.query, 2)

  // A new remember after restart compares against persisted vectors of existing records: only the newcomer is embedded.
  const d = await m2.remember({ scope: 'project', kind: 'semantic', content: 'PostgreSQL vacuum tuning notes for analytics tables' })
  assert.equal(d.duplicate, false); assert.equal(c2.passage, 1, 'only the new record was passage-embedded'); assert.equal(vi2.count(), 4)
  vi2.close(); fts2.close()

  // An `index` that exposes vector methods is auto-detected when vectorIndex is omitted.
  const c3 = freshCounters(); const vi3 = new SqliteVectorIndex({ dbPath })
  const m3 = new MemoryService({ file, embedder: countingEmbedder(base, c3), index: vi3, clock: () => 3000 })
  assert.equal(m3.vectorIndex, vi3)
  const hits3 = await m3.recall('QEMU microVM container runtime', { scope: 'project', maxItems: 2 })
  assert.equal(hits3[0].id, a.record.id); assert.equal(c3.passage, 0); assert.equal(c3.query, 1)
  vi3.close()
})

test('(b2) memory fallback without vectorIndex keeps working and a stale/absent index entry is backfilled on recall', async (t) => {
  const dir = dirOf(t); const dbPath = path.join(dir, 'vectors.sqlite'); const file = path.join(dir, 'records.json')
  const base = new LocalHashEmbedding({ dimensions: 64 })
  const c1 = freshCounters(); const m1 = new MemoryService({ file, embedder: countingEmbedder(base, c1), clock: () => 1000 })
  const a = await m1.remember({ scope: 'project', content: 'QEMU microVM container runtime uses Alpine Linux' })
  assert.equal(c1.passage, 1)
  // Reopen the same records with a fresh, empty vector index: recall must fall back, backfill and still rank correctly.
  const c2 = freshCounters(); const vi = new SqliteVectorIndex({ dbPath, modelKey: base.name, dim: 64 })
  const m2 = new MemoryService({ file, embedder: countingEmbedder(base, c2), vectorIndex: vi, clock: () => 2000 })
  assert.equal(vi.count(), 0)
  const hits = await m2.recall('QEMU microVM container runtime', { scope: 'project', maxItems: 2 })
  assert.equal(hits[0].id, a.record.id); assert.equal(c2.passage, 1, 'missing persisted vector was recomputed'); assert.equal(c2.query, 1)
  assert.equal(vi.count(), 1); assert.ok(vi.get(a.record.id) instanceof Float32Array)
  const c2b = c2.passage; await m2.recall('QEMU microVM container runtime', { scope: 'project', maxItems: 2 })
  assert.equal(c2.passage, c2b, 'second recall is served from the backfilled vector index')
  vi.close()
})

test('(c) search filters: scope/scopes/includeGlobal/kinds/allowedIds/limit', (t) => {
  const dir = dirOf(t); const idx = new SqliteVectorIndex({ dbPath: path.join(dir, 'v.sqlite') })
  const rows = [
    ['p1', 'project', 'semantic', [1, 0, 0]],
    ['p2', 'project', 'preference', [0.9, 0.1, 0]],
    ['m1', 'mission', 'episodic', [0.8, 0.2, 0]],
    ['g1', 'global', 'semantic', [0.7, 0.3, 0]],
    ['g2', 'global', 'preference', [0.6, 0.4, 0]],
  ]
  for (const [id, scope, kind, v] of rows) idx.upsert(id, { scope, kind, vector: v })
  const ids = (opts) => idx.search([1, 0, 0], { limit: 50, ...opts }).map((h) => h.id)
  assert.deepEqual(ids({}), ['p1', 'p2', 'm1', 'g1', 'g2'])
  assert.deepEqual(ids({ scope: 'project' }), ['p1', 'p2', 'g1', 'g2'], 'non-global scope includes global by default')
  assert.deepEqual(ids({ scope: 'project', includeGlobal: false }), ['p1', 'p2'])
  assert.deepEqual(ids({ scope: 'global' }), ['g1', 'g2'])
  assert.deepEqual(ids({ scope: 'global', includeGlobal: false }), ['g1', 'g2'])
  assert.deepEqual(ids({ scopes: ['mission'] }), ['m1'], 'explicit scopes do not add global')
  assert.deepEqual(ids({ scopes: ['project', 'mission'], includeGlobal: false }), ['p1', 'p2', 'm1'])
  assert.deepEqual(ids({ scopes: [] }), [], 'empty scopes admits nothing')
  assert.deepEqual(ids({ includeGlobal: false }), ['p1', 'p2', 'm1'], 'unscoped includeGlobal=false excludes global')
  assert.deepEqual(ids({ kinds: ['preference'] }), ['p2', 'g2'])
  assert.deepEqual(ids({ scope: 'project', kinds: ['preference'] }), ['p2', 'g2'])
  assert.deepEqual(ids({ kinds: [] }), [])
  assert.deepEqual(ids({ allowedIds: ['p2', 'g1', 'missing'] }), ['p2', 'g1'])
  assert.deepEqual(ids({ allowedIds: new Set(['m1']) }), ['m1'])
  assert.deepEqual(ids({ allowedIds: [] }), [])
  assert.deepEqual(ids({ limit: 2 }), ['p1', 'p2'])
  const hits = idx.search([1, 0, 0], { limit: 50 })
  for (let i = 1; i < hits.length; i++) assert.ok(hits[i - 1].score >= hits[i].score, 'sorted by score desc')
  for (const h of hits) assert.deepEqual(Object.keys(h).sort(), ['id', 'score'])
  approx(hits[0].score, 1, 0); approx(hits[1].score, 0.9 / Math.sqrt(0.9 * 0.9 + 0.1 * 0.1), 1e-5)
  idx.close()
})

test('(d) forget/consolidate remove vectors: index rows and search hits are cleaned', async (t) => {
  const dir = dirOf(t); const dbPath = path.join(dir, 'memory.sqlite'); const file = path.join(dir, 'records.json'); let now = 1000
  const vi = new SqliteVectorIndex({ dbPath }); const emb = new LocalHashEmbedding({ dimensions: 64 })
  const m = new MemoryService({ file, embedder: emb, vectorIndex: vi, clock: () => now })
  const a = await m.remember({ scope: 'project', kind: 'semantic', content: 'cache invalidation uses versioned keys' })
  const b = await m.remember({ scope: 'project', kind: 'semantic', content: 'cache invalidation uses versioned keys for each entry' })
  const c = await m.remember({ scope: 'project', kind: 'semantic', content: 'worktree merge queue drains sequentially' })
  const exp = await m.remember({ scope: 'mission', kind: 'episodic', content: 'temporary mission note about merge queue', expiresAt: 1500 })
  assert.equal(a.duplicate, false); assert.equal(b.duplicate, false, 'near-duplicate below the remember threshold is stored separately')
  assert.equal(vi.count(), 4)
  // forget by id
  const f1 = m.forget({ id: c.record.id, reason: 'test' }); assert.equal(f1.removed, 1); assert.equal(vi.get(c.record.id), null); assert.equal(vi.count(), 3)
  assert.ok(!vi.search(emb.embed('worktree merge queue drains sequentially'), { limit: 10 }).some((h) => h.id === c.record.id), 'forgotten record is not searchable in the vector index')
  // consolidate: expiry + near-duplicate merge (explicit threshold keeps the fixture deterministic)
  now = 2000
  const r1 = await m.consolidate({ scope: 'mission' }); assert.equal(r1.removedExpired, 1); assert.equal(r1.mergedDuplicates, 0)
  assert.equal(vi.get(exp.record.id), null); assert.equal(vi.count(), 2)
  assert.ok(!vi.search(emb.embed('temporary mission note about merge queue'), { limit: 10 }).some((h) => h.id === exp.record.id), 'expired record is not searchable in the vector index')
  const r2 = await m.consolidate({ scope: 'project', nearThreshold: 0.8 }); assert.equal(r2.mergedDuplicates, 1); assert.equal(r2.remaining, 1)
  assert.deepEqual(m.export().map((r) => r.id), [a.record.id])
  assert.equal(vi.count(), 1); assert.equal(vi.get(b.record.id), null); assert.ok(vi.get(a.record.id) instanceof Float32Array)
  assert.deepEqual(vi.search(emb.embed('cache invalidation uses versioned keys'), { limit: 10 }).map((h) => h.id), [a.record.id])
  // forget by scope empties the vector table through sync
  const f2 = m.forget({ scope: 'project' }); assert.equal(f2.removed, 1); assert.equal(vi.count(), 0); assert.deepEqual(vi.search(emb.embed('cache invalidation'), { limit: 10 }), [])
  vi.close()
})

test('(e) dim mismatch is skipped safely; model/dim change marks old vectors stale and rebuilds', (t) => {
  const dir = dirOf(t); const dbPath = path.join(dir, 'v.sqlite')
  const idx = new SqliteVectorIndex({ dbPath, modelKey: 'm1', dim: 3 })
  idx.upsert('a', { scope: 'project', kind: 'semantic', vector: [1, 0, 0] })
  idx.upsert('b', { scope: 'project', kind: 'semantic', vector: [0, 1, 0] })
  assert.deepEqual(idx.search([1, 0, 0, 0], { limit: 10 }), [], 'query with another dim is skipped, never scored')
  assert.deepEqual(idx.search([1, 0], { limit: 10 }), [])
  assert.deepEqual(idx.search([1, 0, 0], { limit: 10 }).map((h) => h.id), ['a', 'b'], 'matching dim still works alongside')
  assert.throws(() => idx.upsert('c', { scope: 'project', kind: 'semantic', vector: [1, 0, 0, 0] }), (e) => e.code === 'VECTOR_DIM_MISMATCH')
  assert.throws(() => idx.upsert('c', { scope: 'project', kind: 'semantic', vector: [1, NaN, 0] }), (e) => e.code === 'VECTOR_INVALID')
  assert.throws(() => idx.upsert('c', { scope: 'project', kind: 'semantic', vector: [] }), (e) => e.code === 'VECTOR_INVALID')
  assert.equal(idx.count(), 2, 'rejected upserts did not touch the table')
  idx.close()

  // Reopen with another model identity/dim: old rows are ignored until the first rebuild upsert drops them.
  const changed = new SqliteVectorIndex({ dbPath, modelKey: 'm2', dim: 4 })
  let st = changed.status(); assert.equal(st.stale, true); assert.equal(st.staleReason, 'model-mismatch'); assert.equal(st.staleCount, 2); assert.equal(st.dim, 4); assert.equal(st.storedModelKey, 'm1'); assert.equal(st.storedDim, 3)
  assert.equal(changed.get('a'), null); assert.equal(changed.getMany(['a', 'b']).size, 0); assert.deepEqual(changed.search([1, 0, 0, 0], { limit: 10 }), [])
  changed.upsert('a', { scope: 'project', kind: 'semantic', vector: [1, 0, 0, 0] })
  st = changed.status(); assert.equal(st.stale, false); assert.equal(st.count, 1); assert.equal(st.modelKey, 'm2'); assert.equal(st.storedModelKey, 'm2'); assert.equal(st.storedDim, 4); assert.deepEqual(st.dims, { 4: 1 })
  assert.deepEqual(Array.from(changed.get('a')), [1, 0, 0, 0]); assert.deepEqual(changed.search([1, 0, 0, 0], { limit: 10 }).map((h) => h.id), ['a'])
  changed.close()

  // Same dim but a different model key is also detected as stale.
  const sameDimPath = path.join(dir, 'same.sqlite'); const v1 = new SqliteVectorIndex({ dbPath: sameDimPath, modelKey: 'model-x', dim: 2 }); v1.upsert('a', { scope: 'project', kind: 'semantic', vector: [1, 0] }); v1.close()
  const v2 = new SqliteVectorIndex({ dbPath: sameDimPath, modelKey: 'model-y', dim: 2 }); assert.equal(v2.status().stale, true); assert.equal(v2.status().staleReason, 'model-mismatch'); assert.equal(v2.get('a'), null); assert.deepEqual(v2.search([1, 0], { limit: 5 }), []); v2.close()

  // Dim change with the same model name is detected through the recorded dim.
  const dimPath = path.join(dir, 'dim.sqlite'); const w1 = new SqliteVectorIndex({ dbPath: dimPath, modelKey: 'same-name', dim: 2 }); w1.upsert('a', { scope: 'project', kind: 'semantic', vector: [1, 0] }); w1.close()
  const w2 = new SqliteVectorIndex({ dbPath: dimPath, modelKey: 'same-name', dim: 5 }); assert.equal(w2.status().stale, true); assert.equal(w2.status().staleReason, 'dim-mismatch'); assert.equal(w2.get('a'), null); w2.reset({ modelKey: 'same-name', dim: 5 }); assert.equal(w2.status().stale, false); assert.equal(w2.count(), 0); w2.close()
})

test('(e2) MemoryService falls back and rebuilds safely when the embedder dimension changes', async (t) => {
  const dir = dirOf(t); const dbPath = path.join(dir, 'memory.sqlite'); const file = path.join(dir, 'records.json')
  const vi1 = new SqliteVectorIndex({ dbPath }); const m1 = new MemoryService({ file, embedder: new LocalHashEmbedding({ dimensions: 32 }), vectorIndex: vi1, clock: () => 1000 })
  const a = await m1.remember({ scope: 'project', content: 'QEMU microVM container runtime uses Alpine Linux' })
  const b = await m1.remember({ scope: 'project', content: 'banana bread recipe with butter' })
  assert.equal(vi1.status().dim, 32); assert.equal(vi1.count(), 2); assert.equal(vi1.get(a.record.id).length, 32); vi1.close()

  const c2 = freshCounters(); const vi2 = new SqliteVectorIndex({ dbPath }); const base48 = new LocalHashEmbedding({ dimensions: 48 })
  const m2 = new MemoryService({ file, embedder: countingEmbedder(base48, c2), vectorIndex: vi2, clock: () => 2000 })
  assert.equal(vi2.status().stale, true, 'old-dim vectors are ignored until rebuilt'); assert.equal(c2.passage, 0)
  const hits = await m2.recall('QEMU microVM container runtime', { scope: 'project', maxItems: 2 })
  assert.equal(hits[0].id, a.record.id); assert.ok(hits[0].components.vector > 0.5 && hits[0].components.vector <= 1, 'rebuilt similarity is a valid cosine, not an error value')
  assert.equal(c2.passage, 2, 'both passages were recomputed with the new embedder'); assert.equal(c2.query, 1)
  assert.equal(vi2.status().dim, 48); assert.equal(vi2.status().stale, false); assert.equal(vi2.count(), 2)
  assert.equal(vi2.get(a.record.id).length, 48); assert.equal(vi2.get(b.record.id).length, 48)
  const expected48 = cosineSimilarity(base48.embed('QEMU microVM container runtime'), base48.embed(`${a.record.content}\n${a.record.summary}`))
  assert.equal(hits[0].components.vector, round4(expected48))
  vi2.close()

  // Third open with the same embedder serves the rebuilt 48-dim vectors without any passage embedding.
  const c3 = freshCounters(); const vi3 = new SqliteVectorIndex({ dbPath })
  const m3 = new MemoryService({ file, embedder: countingEmbedder(base48, c3), vectorIndex: vi3, clock: () => 3000 })
  const again = await m3.recall('QEMU microVM container runtime', { scope: 'project', maxItems: 2 })
  assert.equal(again[0].id, a.record.id); assert.equal(c3.passage, 0); assert.equal(c3.query, 1); assert.equal(again[0].components.vector, hits[0].components.vector)
  vi3.close()
})

test('(f) missing node:sqlite produces a clear constructor error', (t) => {
  const dir = dirOf(t); const dbPath = path.join(dir, 'v.sqlite')
  assert.throws(() => new SqliteVectorIndex({ dbPath, DatabaseSync: null }), (e) => e.code === 'SQLITE_UNAVAILABLE' && /node:sqlite/.test(e.message) && /DatabaseSync/.test(e.message))
  assert.equal(fs.existsSync(dbPath), false, 'no database file is created when the driver is unavailable')
  assert.throws(() => new SqliteVectorIndex({}), /requires dbPath/)
  assert.throws(() => new SqliteVectorIndex({ dbPath, dim: 0 }), /dim must be a positive integer/)
  class Broken { constructor() { throw new Error('SQLITE_CANTOPEN: unable to open database file') } }
  assert.throws(() => new SqliteVectorIndex({ dbPath, DatabaseSync: Broken }), (e) => e.code === 'VECTOR_INDEX_OPEN_FAILED' && /SQLITE_CANTOPEN/.test(e.message) && e.cause instanceof Error)
})
