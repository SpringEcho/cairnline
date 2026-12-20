// SPDX-License-Identifier: MIT
// M4 memory embeddings (ADR-0068). LocalHashEmbedding is a deterministic,
// offline, multilingual character/word n-gram vectorizer (no network/model
// weights) used as the bundled default for hybrid recall. ExternalEmbeddingAdapter
// is an OpenAI-compatible /embeddings client for configurable external models;
// API keys are never logged or persisted.

const fnv1a = (text, seed = 2166136261) => { let h = seed >>> 0; for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0 } return h >>> 0 }
const normalize = (text) => String(text ?? '').toLowerCase().normalize('NFKC')
export function tokenize(text) {
  const s = normalize(text); const out = []
  const words = s.match(/[a-z0-9_]+/g) ?? []; out.push(...words)
  for (const ch of s) { if (/[\u3400-\u9fff\uf900-\ufaff]/.test(ch)) out.push(ch) }
  const compact = s.replace(/\s+/g, ' ')
  for (let i = 0; i + 1 < compact.length; i++) { const a = compact[i], b = compact[i + 1]; if (/[\p{L}\p{N}]/u.test(a) && /[\p{L}\p{N}]/u.test(b)) out.push(`2:${a}${b}`); if (i + 2 < compact.length) { const c = compact[i + 2]; if (/[\p{L}\p{N}]/u.test(c)) out.push(`3:${a}${b}${c}`) } }
  return out
}
export class LocalHashEmbedding {
  constructor({ dimensions = 256 } = {}) { if (!Number.isInteger(dimensions) || dimensions < 8) throw new TypeError('dimensions must be >= 8'); this.dimensions = dimensions; this.name = 'local-hash-ngram'; this.quantized = false }
  embed(text) { const v = new Float32Array(this.dimensions); for (const tok of tokenize(text)) { const h = fnv1a(tok); const idx = h % this.dimensions; const sign = (fnv1a(tok, 2166136261 ^ 0x9e3779b9) & 1) ? 1 : -1; v[idx] += sign * (1 + Math.min(3, tok.length) * 0.25) } let norm = 0; for (let i = 0; i < v.length; i++) norm += v[i] * v[i]; norm = Math.sqrt(norm) || 1; for (let i = 0; i < v.length; i++) v[i] = v[i] / norm; return Array.from(v) }
  embedBatch(texts) { return (Array.isArray(texts) ? texts : [texts]).map((t) => this.embed(t)) }
}
export function cosineSimilarity(a, b) { if (!a || !b || a.length !== b.length) return 0; let dot = 0, na = 0, nb = 0; for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i] } return dot / ((Math.sqrt(na) || 1) * (Math.sqrt(nb) || 1)) }
export class ExternalEmbeddingAdapter {
  constructor({ baseUrl, model, apiKey = null, timeoutMs = 15000, endpoint = '/embeddings', fetchImpl = fetch } = {}) { if (!baseUrl) throw new TypeError('ExternalEmbeddingAdapter requires baseUrl'); if (!model) throw new TypeError('ExternalEmbeddingAdapter requires model'); this.baseUrl = String(baseUrl).replace(/\/+$/, ''); this.model = model; this.apiKey = apiKey; this.timeoutMs = timeoutMs; this.endpoint = endpoint; this.fetchImpl = fetchImpl; this.name = `external:${model}` }
  async embed(text) { const r = await this.embedBatch([text]); return r[0] }
  async embedBatch(texts) {
    const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), this.timeoutMs)
    try { const headers = { 'content-type': 'application/json' }; if (this.apiKey) headers.authorization = `Bearer ${this.apiKey}`; const res = await this.fetchImpl(`${this.baseUrl}${this.endpoint}`, { method: 'POST', headers, body: JSON.stringify({ model: this.model, input: Array.isArray(texts) ? texts : [texts] }), signal: controller.signal }); const text = await res.text(); if (!res.ok) { const e = new Error(`embedding HTTP ${res.status}: ${text.slice(0, 200)}`); e.code = 'EMBEDDING_HTTP_ERROR'; e.status = res.status; throw e } let json; try { json = JSON.parse(text) } catch { const e = new Error('embedding response is not JSON'); e.code = 'EMBEDDING_INVALID_RESPONSE'; throw e } const data = Array.isArray(json?.data) ? [...json.data].sort((a, b) => (a.index ?? 0) - (b.index ?? 0)) : null; if (!data || data.some((d) => !Array.isArray(d.embedding))) { const e = new Error('embedding response missing data[].embedding'); e.code = 'EMBEDDING_INVALID_RESPONSE'; throw e } return data.map((d) => d.embedding) } catch (error) { if (error?.name === 'AbortError') { const e = new Error(`embedding request timed out after ${this.timeoutMs}ms`); e.code = 'EMBEDDING_TIMEOUT'; throw e } throw error } finally { clearTimeout(timer) }
  }
}
export function createEmbeddingService({ provider = 'local', local = null, external = null } = {}) {
  const localEmbedder = local ?? new LocalHashEmbedding()
  return { provider, local: localEmbedder, external: external ?? null, name: provider === 'external' && external ? external.name : localEmbedder.name,
    async embed(text) { if (provider === 'external') { if (!this.external) { const e = new Error('external embedding provider not configured'); e.code = 'EMBEDDING_UNAVAILABLE'; throw e } return this.external.embed(text) } return this.local.embed(text) },
    async embedBatch(texts) { if (provider === 'external') { if (!this.external) { const e = new Error('external embedding provider not configured'); e.code = 'EMBEDDING_UNAVAILABLE'; throw e } return this.external.embedBatch(texts) } return this.local.embedBatch(texts) } }
}
