// SPDX-License-Identifier: MIT
// ADR-0073: NeuralLocalEmbedding wiring/prefix/pooling unit tests (real model smoke separate).
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { NeuralLocalEmbedding, meanPoolNormalize } from '../src/memory/neural-embedding.js'
import { MemoryService } from '../src/memory/memory-service.js'

test('missing bundled model is explicit EMBEDDING_MODEL_UNAVAILABLE and embed rejects', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cairnline-neural-missing-')); try { const e = new NeuralLocalEmbedding({ runtimeDir: dir }); assert.equal(e.status().available, false); assert.equal(e.status().code, 'EMBEDDING_MODEL_UNAVAILABLE'); await assert.rejects(() => e.embed('x'), (err) => err.code === 'EMBEDDING_MODEL_UNAVAILABLE' && err.blocked === true) } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test('meanPoolNormalize masks padding and returns unit vector', () => { const data = new Float32Array([3, 4, 100, 100, 100, 100]); const v = meanPoolNormalize(data, 2, 3, [1, 0, 0]); assert.ok(Math.abs(v[0] - 0.6) < 1e-6 && Math.abs(v[1] - 0.8) < 1e-6); assert.ok(Math.abs(Math.hypot(...v) - 1) < 1e-6) })

test('NeuralLocalEmbedding uses e5 query/passage prefixes, pads batch, and MemoryService calls query/passage hooks', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cairnline-neural-fake-')); try {
    for (const f of ['tokenizer.json', 'config.json', 'tokenizer_config.json']) fs.writeFileSync(path.join(dir, f), '{}'); fs.writeFileSync(path.join(dir, 'model_quantized.onnx'), 'x')
    const seen = []; let feedsSeen = null
    class FakeTensor { constructor(type, data, dims) { this.type = type; this.data = data; this.dims = dims } }
    const tokenizerFactory = () => ({ encode(text) { seen.push(text); return { ids: [1, 2, 3, 4], attention_mask: [1, 1, 1, 0] } } })
    const sessionFactory = async () => ({ inputNames: ['input_ids', 'attention_mask', 'token_type_ids'], outputNames: ['last_hidden_state'], run: async (feeds) => { feedsSeen = feeds; const n = feeds.input_ids.dims[0] * feeds.input_ids.dims[1] * 2; return { last_hidden_state: { data: new Float32Array(n).fill(1), dims: [feeds.input_ids.dims[0], feeds.input_ids.dims[1], 2] } } } })
    const e = new NeuralLocalEmbedding({ runtimeDir: dir, dimensions: 2, tokenizerFactory, sessionFactory, ort: { Tensor: FakeTensor } }); const q = await e.embedQuery('hello'); const p = await e.embedPassage('doc'); assert.equal(q.length, 2); assert.equal(p.length, 2); assert.deepEqual(seen, ['query: hello', 'passage: doc']); assert.equal(feedsSeen.input_ids.dims[0], 1); assert.ok(feedsSeen.token_type_ids); assert.ok(Math.abs(Math.hypot(...q) - 1) < 1e-6)
    const calls = []; const fakeEmbedder = { embed: async (t) => { calls.push(['embed', t]); return [1, 0] }, embedPassage: async (t) => { calls.push(['passage', t]); return [1, 0] }, embedQuery: async (t) => { calls.push(['query', t]); return [1, 0] } }; const m = new MemoryService({ embedder: fakeEmbedder }); await m.remember({ scope: 'project', content: 'container isolation note' }); await m.recall('container isolation', { scope: 'project' }); assert.ok(calls.some((c) => c[0] === 'passage')); assert.ok(calls.some((c) => c[0] === 'query'))
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})
