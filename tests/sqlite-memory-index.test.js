// SPDX-License-Identifier: MIT
// ADR-0075: SQLite FTS5 memory index + MemoryService hybrid recall tests.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { SqliteMemoryIndex } from '../src/memory/sqlite-memory-index.js'
import { MemoryService } from '../src/memory/memory-service.js'
import { LocalHashEmbedding } from '../src/memory/embeddings.js'

const dirOf = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cairnline-fts-')); t.after(() => { try { fs.rmSync(d, { recursive: true, force: true }) } catch {} }); return d }

test('SqliteMemoryIndex sync/search BM25 with scope filter and durable reopen', (t) => {
  const dir = dirOf(t); const dbPath = path.join(dir, 'memory.sqlite'); const idx = new SqliteMemoryIndex({ dbPath }); idx.sync([{ id: 'a', scope: 'project', kind: 'semantic', content: 'QEMU container isolation uses microVM', summary: 'container' }, { id: 'b', scope: 'project', kind: 'semantic', content: 'banana bread recipe with butter', summary: 'recipe' }, { id: 'c', scope: 'mission', kind: 'episodic', content: 'QEMU container isolation fixed conflict', summary: 'fix' }]); assert.equal(idx.count(), 3)
  const hits = idx.search('QEMU container isolation', { scope: 'project' }); assert.ok(hits.length >= 1); assert.equal(hits[0].id, 'a'); assert.ok(hits.every((h) => ['project', 'global'].includes(h.scope)))
  assert.equal(idx.search('banana', { scope: 'mission' }).length, 0); idx.sync([{ id: 'x', scope: 'global', kind: 'semantic', content: 'replace all', summary: 'x' }]); assert.equal(idx.count(), 1); idx.close(); const reopened = new SqliteMemoryIndex({ dbPath }); assert.equal(reopened.count(), 1); assert.equal(reopened.search('replace', { scope: 'global' })[0].id, 'x'); reopened.close()
})

test('MemoryService with SqliteMemoryIndex mirrors records, uses FTS component in recall and forget updates index', async (t) => {
  const dir = dirOf(t); const dbPath = path.join(dir, 'memory.sqlite'); const index = new SqliteMemoryIndex({ dbPath }); const m = new MemoryService({ file: path.join(dir, 'records.json'), embedder: new LocalHashEmbedding({ dimensions: 128 }), index, clock: () => 1000 })
  await m.remember({ scope: 'project', content: 'QEMU container isolation uses Alpine microVM and TCG acceleration', refs: ['adr:56'] }); await m.remember({ scope: 'project', content: 'banana bread recipe with butter and sugar' }); assert.equal(index.count(), 2)
  const hits = await m.recall('QEMU container isolation', { scope: 'project', maxItems: 2 }); assert.ok(hits[0].content.includes('QEMU container')); assert.ok('fts' in hits[0].components); assert.ok(hits[0].components.fts > 0)
  m.forget({ scope: 'project', reason: 'cleanup' }); assert.equal(index.count(), 0); const m2 = new MemoryService({ file: path.join(dir, 'records.json'), embedder: new LocalHashEmbedding({ dimensions: 128 }), index, clock: () => 2000 }); assert.equal(m2.status().records, 0); assert.equal(index.count(), 0); index.close()
})
