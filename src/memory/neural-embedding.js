// SPDX-License-Identifier: MIT
// M4 default bundled neural embedding (ADR-0073): multilingual-e5-small
// (MIT) INT8 ONNX + HuggingFace tokenizer, offline CPU via onnxruntime-node.
// E5 requires "query: " for queries and "passage: " for passages; mean pooling
// over attention mask + L2 normalization produces 384-dim vectors.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const EMBEDDING_MODEL_UNAVAILABLE_CODE = 'EMBEDDING_MODEL_UNAVAILABLE'
export function meanPoolNormalize(lastHiddenState, dims, length, mask) {
  const out = new Float32Array(dims); let count = 0
  for (let t = 0; t < length; t++) { if (mask && !mask[t]) continue; count++; const base = t * dims; for (let d = 0; d < dims; d++) out[d] += lastHiddenState[base + d] }
  count = count || 1; let norm = 0; for (let d = 0; d < dims; d++) { out[d] /= count; norm += out[d] * out[d] } norm = Math.sqrt(norm) || 1; const result = new Array(dims); for (let d = 0; d < dims; d++) result[d] = out[d] / norm; return result
}
export class NeuralLocalEmbedding {
  constructor(options = {}) {
    const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
    this.runtimeDir = path.resolve(options.runtimeDir ?? process.env.CAIRNLINE_EMBEDDING_MODEL_DIR ?? path.join(home, 'cairnline', 'runtime', 'embedding-model', 'e5-small'))
    this.modelFile = options.modelFile ?? 'model_quantized.onnx'; this.tokenizerFile = options.tokenizerFile ?? 'tokenizer.json'; this.configFile = options.configFile ?? 'config.json'; this.tokenizerConfigFile = options.tokenizerConfigFile ?? 'tokenizer_config.json'
    this.dimensions = options.dimensions ?? 384; this.maxLength = options.maxLength ?? 512; this.name = 'neural:e5-small-int8'; this.quantized = true
    this._tokenizer = null; this._session = null; this._ort = options.ort ?? null; this._initPromise = null; this._status = null
    this._tokenizerFactory = options.tokenizerFactory ?? null; this._sessionFactory = options.sessionFactory ?? null
  }
  status() {
    if (this._status) return this._status
    const files = [this.modelFile, this.tokenizerFile, this.configFile, this.tokenizerConfigFile]; const checked = files.map((f) => ({ path: path.join(this.runtimeDir, f), exists: fs.existsSync(path.join(this.runtimeDir, f)) }))
    const available = checked.every((c) => c.exists)
    this._status = available ? { available: true, blocked: false, code: null, runtime: 'onnxruntime-node', name: this.name, dimensions: this.dimensions, model: 'multilingual-e5-small', quantized: true, license: 'MIT', checked } : { available: false, blocked: true, code: EMBEDDING_MODEL_UNAVAILABLE_CODE, runtime: null, name: this.name, reason: 'bundled neural embedding model files missing', checked }
    return this._status
  }
  requireOrBlock() { const s = this.status(); if (!s.available) { const e = new Error(`neural embedding model blocked (${s.code})`); e.code = s.code; e.blocked = true; e.status = s; throw e } return s }
  async init() {
    this.requireOrBlock(); if (this._tokenizer && this._session) return this
    if (this._initPromise) return this._initPromise
    this._initPromise = (async () => {
      try {
        if (!this._tokenizer) { const { Tokenizer } = await import('@huggingface/tokenizers'); const tj = JSON.parse(fs.readFileSync(path.join(this.runtimeDir, this.tokenizerFile), 'utf8')); const tc = JSON.parse(fs.readFileSync(path.join(this.runtimeDir, this.tokenizerConfigFile), 'utf8')); this._tokenizer = this._tokenizerFactory ? this._tokenizerFactory(tj, tc) : new Tokenizer(tj, tc) }
        if (!this._session) { if (!this._ort) this._ort = await import('onnxruntime-node'); this._session = this._sessionFactory ? await this._sessionFactory(this) : await this._ort.InferenceSession.create(path.join(this.runtimeDir, this.modelFile)) }
      } catch (error) { this._initPromise = null; const e = new Error(`neural embedding model load failed: ${error?.message ?? String(error)}`); e.code = 'EMBEDDING_MODEL_LOAD_FAILED'; throw e }
      return this
    })(); return this._initPromise
  }
  async embedBatch(texts, prefix = 'passage') {
    const list = Array.isArray(texts) ? texts : [texts]; if (list.length === 0) return []; await this.init()
    const prefixed = list.map((t) => `${prefix ? `${prefix}: ` : ''}${String(t ?? '')}`); const encodings = prefixed.map((t) => { const e = this._tokenizer.encode(t); let ids = Array.from(e.ids ?? []); let mask = Array.from(e.attention_mask ?? ids.map(() => 1)); if (ids.length > this.maxLength) { ids = ids.slice(0, this.maxLength); mask = mask.slice(0, this.maxLength) } if (ids.length === 0) { ids = [0]; mask = [1] } return { ids, mask } })
    const maxLen = Math.max(...encodings.map((e) => e.ids.length)); const batch = encodings.length; const ids = new BigInt64Array(batch * maxLen); const mask = new BigInt64Array(batch * maxLen); const types = new BigInt64Array(batch * maxLen)
    encodings.forEach((e, i) => { for (let j = 0; j < maxLen; j++) { const idx = i * maxLen + j; ids[idx] = BigInt(j < e.ids.length ? e.ids[j] : 0); mask[idx] = BigInt(j < e.mask.length ? e.mask[j] : 0); types[idx] = 0n } })
    const ort = this._ort; const feeds = { input_ids: new ort.Tensor('int64', ids, [batch, maxLen]), attention_mask: new ort.Tensor('int64', mask, [batch, maxLen]) }; const inputNames = this._session.inputNames ?? []; if (inputNames.includes('token_type_ids')) feeds.token_type_ids = new ort.Tensor('int64', types, [batch, maxLen])
    const output = await this._session.run(feeds); const key = (this._session.outputNames ?? ['last_hidden_state']).find((n) => output[n]) ?? 'last_hidden_state'; const tensor = output[key]; if (!tensor?.data) { const e = new Error('embedding model output missing last_hidden_state'); e.code = 'EMBEDDING_INVALID_OUTPUT'; throw e }
    const dims = tensor.dims?.[2] ?? this.dimensions; const results = []; for (let i = 0; i < batch; i++) { const start = i * maxLen * dims; const slice = tensor.data.subarray(start, start + maxLen * dims); results.push(meanPoolNormalize(slice, dims, maxLen, encodings[i].mask)) } return results
  }
  async embed(text) { const r = await this.embedBatch([text], 'passage'); return r[0] }
  async embedPassage(text) { const r = await this.embedBatch([text], 'passage'); return r[0] }
  async embedQuery(text) { const r = await this.embedBatch([text], 'query'); return r[0] }
}
