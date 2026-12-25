// SPDX-License-Identifier: MIT
// M4 Memory Service (ADR-0068): remember / recall / forget / consolidate seam
// with local hybrid recall (keyword + vector + recency + importance), secret
// rejection, dedupe/near-duplicate, topic conflict preservation, TTL, audited
// deletion without content, and global-scope review gate. Durable JSON store.
// ADR-0089: optional persistent passage vectors (vectorIndex) so a restart no
// longer has to re-embed records that were already indexed.
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { newId } from '../core/util.js'
import { LocalHashEmbedding, cosineSimilarity, tokenize } from './embeddings.js'

const SCOPES = new Set(['mission', 'project', 'global']); const KINDS = new Set(['episodic', 'semantic', 'procedural', 'preference'])
const SECRET_PATTERNS = [
  /sk-[A-Za-z0-9_-]{16,}/i, /gh[pousr]_[A-Za-z0-9]{20,}/i, /github_pat_[A-Za-z0-9_]{20,}/i,
  /AKIA[0-9A-Z]{16}/, /AIza[0-9A-Za-z_-]{20,}/, /xox[baprs]-[A-Za-z0-9-]{10,}/i,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/, /(?:api[_-]?key|secret|password|passwd|access[_-]?token|auth[_-]?token)\s*[:=]\s*['"]?[^\s'"]{8,}/i,
  /Bearer\s+[A-Za-z0-9._~+/=-]{12,}/i,
]
export const MEMORY_SENSITIVE_CODE = 'MEMORY_SENSITIVE_REJECTED'
export function containsSensitive(text) { const s = String(text ?? ''); return SECRET_PATTERNS.some((re) => re.test(s)) }
const hashContent = (s) => crypto.createHash('sha256').update(String(s).trim().replace(/\s+/g, ' ').toLowerCase()).digest('hex')
const summaryOf = (s, max = 160) => { const t = String(s).replace(/\s+/g, ' ').trim(); return t.length <= max ? t : t.slice(0, max - 1) + '…' }
const embedderKey = (e) => String(e?.name ?? 'custom')
const vectorText = (r) => `${r.content}\n${r.summary}`
const isVectorIndex = (x) => !!x && typeof x.upsert === 'function' && typeof x.get === 'function' && typeof x.search === 'function'

export class MemoryService {
  constructor({ file = null, auditFile, embedder = new LocalHashEmbedding(), clock = Date.now, nearDuplicateThreshold = 0.95, maxRecordChars = 32 * 1024, index = null, vectorIndex = null } = {}) {
    this.file = file ? path.resolve(file) : null; this.auditFile = auditFile === undefined ? (this.file ? this.file.replace(/\.json$/i, '.audit.jsonl') : null) : (auditFile ? path.resolve(auditFile) : null)
    this.embedder = embedder; this.clock = clock; this.nearDuplicateThreshold = nearDuplicateThreshold; this.maxRecordChars = maxRecordChars; this.index = index; this.records = []; this._vectors = new Map()
    // ADR-0089: an explicit vectorIndex wins; otherwise an `index` that also exposes vector methods is reused. The plain SqliteMemoryIndex (FTS only) is never treated as a vector index.
    this.vectorIndex = isVectorIndex(vectorIndex) ? vectorIndex : (isVectorIndex(index) ? index : null)
    this._modelKey = embedderKey(this.embedder); this._embedderDim = Number.isInteger(this.embedder?.dimensions) && this.embedder.dimensions > 0 ? this.embedder.dimensions : null
    if (this.file && fs.existsSync(this.file)) { try { const data = JSON.parse(fs.readFileSync(this.file, 'utf8')); if (Array.isArray(data.records)) this.records = data.records } catch { throw Object.assign(new Error('memory store is corrupt'), { code: 'MEMORY_STORE_CORRUPT' }) } }
    if (this.vectorIndex && typeof this.vectorIndex.configure === 'function') { try { this.vectorIndex.configure({ modelKey: this._modelKey, dim: this._embedderDim }) } catch { /* vector cache failure must not break memory */ } }
    if (this.index?.sync) this.index.sync(this.records)
    this._syncVectors()
  }
  _syncVectors() { const vi = this.vectorIndex; if (!vi || typeof vi.sync !== 'function') return; try { vi.sync(this.records) } catch { /* vector cache failure must not break memory */ } }
  _indexGet(id) { const vi = this.vectorIndex; if (!vi || typeof vi.get !== 'function') return null; try { const v = vi.get(id); if (!v || !v.length) return null; if (this._embedderDim != null && v.length !== this._embedderDim) return null; return v } catch { return null } }
  _indexUpsert(record, vector) {
    const vi = this.vectorIndex; if (!vi || typeof vi.upsert !== 'function' || !vector || !vector.length) return
    const entry = { scope: record.scope, kind: record.kind, vector, updatedAt: this.clock() }
    try { vi.upsert(record.id, entry) } catch (error) {
      if (error?.code !== 'VECTOR_DIM_MISMATCH' || typeof vi.reset !== 'function') return
      // The embedder now produces another dimension: drop old-dim rows and rebuild from this record on.
      try { vi.reset({ modelKey: this._modelKey, dim: vector.length }); vi.upsert(record.id, entry) } catch { /* vector cache failure must not break memory */ }
    }
  }
  _indexDelete(id) { const vi = this.vectorIndex; if (!vi || typeof vi.delete !== 'function') return; try { vi.delete(id) } catch { /* vector cache failure must not break memory */ } }
  _storedVectors(records, dim) {
    const vi = this.vectorIndex; if (!vi || !records.length) return null; const out = new Map()
    try {
      if (typeof vi.getMany === 'function') { const m = vi.getMany(records.map((r) => r.id)); if (m && typeof m.forEach === 'function') m.forEach((v, id) => { if (v && v.length === dim) out.set(String(id), v) }); return out }
      if (typeof vi.get === 'function') { for (const r of records) { const v = vi.get(r.id); if (v && v.length === dim) out.set(String(r.id), v) } return out }
    } catch { return new Map() }
    return null
  }
  async _recordVector(record, expectedDim = null) {
    let vec = this._indexGet(record.id)
    if (vec && expectedDim != null && vec.length !== expectedDim) vec = null
    if (vec) return vec
    vec = await this._vector(vectorText(record))
    this._indexUpsert(record, vec)
    return vec
  }
  _save() { if (this.file) { fs.mkdirSync(path.dirname(this.file), { recursive: true }); const tmp = `${this.file}.${process.pid}.${Date.now()}.tmp`; fs.writeFileSync(tmp, JSON.stringify({ version: 1, updatedAt: this.clock(), records: this.records }, null, 2) + '\n', 'utf8'); fs.renameSync(tmp, this.file) } if (this.index?.sync) this.index.sync(this.records); this._syncVectors() }
  _audit(entry) { if (!this.auditFile) return; fs.mkdirSync(path.dirname(this.auditFile), { recursive: true }); fs.appendFileSync(this.auditFile, JSON.stringify({ at: this.clock(), ...entry }) + '\n', 'utf8') }
  async _vector(text, kind = 'passage') { const key = `${kind}:${hashContent(text)}`; if (this._vectors.has(key)) return this._vectors.get(key); let v; if (kind === 'query' && typeof this.embedder.embedQuery === 'function') v = await this.embedder.embedQuery(text); else if (kind === 'passage' && typeof this.embedder.embedPassage === 'function') v = await this.embedder.embedPassage(text); else v = await this.embedder.embed(text); this._vectors.set(key, v); if (this._vectors.size > 4096) { const first = this._vectors.keys().next().value; this._vectors.delete(first) } return v }
  async remember(input = {}) {
    const scope = input.scope ?? 'global'; const kind = input.kind ?? 'semantic'; const content = input.content
    if (!SCOPES.has(scope)) throw Object.assign(new TypeError(`invalid memory scope: ${scope}`), { code: 'MEMORY_INVALID_SCOPE' }); if (!KINDS.has(kind)) throw Object.assign(new TypeError(`invalid memory kind: ${kind}`), { code: 'MEMORY_INVALID_KIND' })
    if (typeof content !== 'string' || !content.trim()) throw new TypeError('memory content must be a non-empty string'); if (content.length > this.maxRecordChars) throw Object.assign(new Error('memory content too large'), { code: 'MEMORY_TOO_LARGE' })
    const summary = input.summary ?? summaryOf(content); const refs = Array.isArray(input.refs) ? input.refs.map(String) : input.refs ? [String(input.refs)] : []; const source = input.source ?? 'explicit'; const topic = input.topic ? String(input.topic) : null
    if (containsSensitive(content) || containsSensitive(summary)) { this._audit({ op: 'reject-sensitive', scope, source }); throw Object.assign(new Error('memory rejected: content looks like a credential/secret'), { code: MEMORY_SENSITIVE_CODE }) }
    const hash = hashContent(content); const now = this.clock(); const existingSame = this.records.filter((r) => r.scope === scope && r.kind === kind && r.status === 'approved' && r.hash === hash)
    if (existingSame.length) { const keep = existingSame[0]; keep.lastUsedAt = now; keep.importance = Math.max(keep.importance, Number.isFinite(input.importance) ? Math.max(0, Math.min(1, input.importance)) : keep.importance); keep.refs = [...new Set([...keep.refs, ...refs])]; this._save(); return { record: { ...keep }, duplicate: true, duplicateReason: 'exact-hash' } }
    const vec = await this._vector(`${content}\n${summary}`); let near = null
    for (const r of this.records) { if (r.scope !== scope || r.kind !== kind || r.status !== 'approved') continue; if (topic && r.topic === topic) continue; const sim = cosineSimilarity(vec, await this._recordVector(r, vec.length)); if (sim >= this.nearDuplicateThreshold && (!near || sim > near.sim)) near = { r, sim } }
    if (near) { near.r.lastUsedAt = now; near.r.importance = Math.max(near.r.importance, Number.isFinite(input.importance) ? Math.max(0, Math.min(1, input.importance)) : near.r.importance); near.r.refs = [...new Set([...near.r.refs, ...refs])]; this._save(); return { record: { ...near.r }, duplicate: true, duplicateReason: 'near-neighbor', similarity: near.sim } }
    const conflicts = topic ? this.records.filter((r) => r.scope === scope && r.topic === topic && r.status === 'approved' && r.hash !== hash).map((r) => r.id) : []
    const record = { id: newId('mem'), scope, kind, content, summary, refs, source: String(source), confidence: clamp01(input.confidence, 0.7), importance: clamp01(input.importance, 0.5), topic, createdAt: now, updatedAt: now, lastUsedAt: null, expiresAt: Number.isFinite(input.expiresAt) ? input.expiresAt : null, hash, status: scope === 'global' && input.approved !== true ? 'pending_review' : 'approved', conflictsWith: conflicts }
    if (conflicts.length) for (const r of this.records) if (conflicts.includes(r.id) && !r.conflictsWith.includes(record.id)) r.conflictsWith.push(record.id)
    this.records.push(record); this._indexUpsert(record, vec); this._audit({ op: 'remember', id: record.id, scope, kind, source: record.source, status: record.status, conflicts: conflicts.length }); this._save(); return { record: { ...record }, duplicate: false }
  }
  review(id, { approved = true } = {}) { const r = this.records.find((x) => x.id === String(id)); if (!r) return null; if (r.status !== 'pending_review') throw Object.assign(new Error(`memory record ${r.id} is not pending review (status: ${r.status})`), { code: 'MEMORY_NOT_PENDING' }); r.status = approved ? 'approved' : 'rejected'; r.updatedAt = this.clock(); if (r.status === 'rejected') this._indexDelete(r.id); this._audit({ op: 'review', id: r.id, status: r.status }); this._save(); return { ...r } }
  async recall(query = '', { scope = null, scopes = null, kinds = null, maxItems = 8, maxChars = 4000, includeGlobal = true, now = this.clock(), includePending = false } = {}) {
    // `new Set(null)` is an (empty, truthy) Set and would filter every record out,
    // so an unscoped recall must keep `allowedScopes` as null rather than wrap it.
    const allowedScopes = Array.isArray(scopes) ? new Set(scopes) : scope ? new Set(scope !== 'global' && includeGlobal ? [scope, 'global'] : [scope]) : null; const allowedKinds = Array.isArray(kinds) ? new Set(kinds) : null
    const q = String(query ?? '').trim(); const qVec = q ? await this._vector(q, 'query') : null; const qTokens = new Set(tokenize(q)); const t = now; let ftsMap = new Map(); if (q && this.index?.search) { try { const hits = this.index.search(q, { scope, scopes, limit: 100, includeGlobal }); hits.forEach((h) => ftsMap.set(h.id, 1 / (h.rank + 1))) } catch { /* FTS cache failure must not break vector recall */ } }
    const eligible = []
    for (const r of this.records) { if (!includePending && r.status !== 'approved') continue; if (allowedScopes && !allowedScopes.has(r.scope)) continue; if (allowedKinds && !allowedKinds.has(r.kind)) continue; if (r.expiresAt !== null && r.expiresAt <= t) continue; eligible.push(r) }
    // ADR-0089: one batched read of persisted passage vectors; only misses (or dim-mismatched rows) call the embedder, then backfill the index.
    const qDim = qVec ? qVec.length : 0; const storedVectors = qVec ? this._storedVectors(eligible, qDim) : null
    const candidates = []
    for (const r of eligible) { let sim = 0
      if (qVec) { let rVec = storedVectors?.get(r.id) ?? null; if (!rVec || rVec.length !== qDim) { rVec = await this._vector(vectorText(r)); this._indexUpsert(r, rVec) } sim = rVec.length === qDim ? cosineSimilarity(qVec, rVec) : 0 }
      const tokens = new Set(tokenize(`${r.content} ${r.summary}`)); let overlap = 0; for (const tok of qTokens) if (tokens.has(tok)) overlap++; const lexical = qTokens.size ? overlap / Math.sqrt(qTokens.size * Math.max(1, tokens.size)) : 0; const ageDays = Math.max(0, t - (r.lastUsedAt ?? r.updatedAt ?? r.createdAt)) / 86400000; const recency = Math.exp(-ageDays / 30); const vectorScore = qVec ? sim : 0; const fts = ftsMap.get(r.id) ?? 0; const score = qVec ? ((this.index ? (0.50 * vectorScore + 0.15 * lexical + 0.10 * fts + 0.15 * r.importance + 0.10 * recency) : (0.55 * vectorScore + 0.20 * lexical + 0.15 * r.importance + 0.10 * recency))) : (0.55 * r.importance + 0.45 * recency)
      candidates.push({ record: r, score, components: { vector: round(vectorScore), lexical: round(lexical), ...(this.index ? { fts: round(fts) } : {}), importance: r.importance, recency: round(recency) } }) }
    candidates.sort((a, b) => b.score - a.score || (b.record.importance - a.record.importance) || (b.record.createdAt - a.record.createdAt)); const out = []; let chars = 0
    for (const c of candidates) { if (out.length >= maxItems) break; const size = c.record.content.length + c.record.summary.length; if (out.length && chars + size > maxChars) continue; out.push({ ...c.record, score: round(c.score), components: c.components }); chars += size; c.record.lastUsedAt = t }
    if (out.length) this._save(); return out
  }
  forget({ id = null, scope = null, source = null, reason = 'requested' } = {}) { const removed = []; const kept = []; for (const r of this.records) { const match = (id !== null && r.id === String(id)) || (id === null && ((scope !== null && r.scope === scope) || (source !== null && r.source === source))); if (match) { removed.push(r); this._indexDelete(r.id); this._audit({ op: 'forget', id: r.id, scope: r.scope, source: r.source, reason: String(reason) }) } else kept.push(r) } if (removed.length) { this.records = kept; this._save() } return { removed: removed.length, ids: removed.map((r) => r.id) } }
  async consolidate({ scope = null, nearThreshold = this.nearDuplicateThreshold } = {}) { const now = this.clock(); let expired = 0, merged = 0; const droppedIds = []; const auditForget = (r, reason) => this._audit({ op: 'forget', id: r.id, scope: r.scope, source: r.source, reason }); const live = []; for (const r of this.records) { if (scope && r.scope !== scope) { live.push(r); continue } if (r.expiresAt !== null && r.expiresAt <= now) { expired++; droppedIds.push(r.id); auditForget(r, 'expired-consolidate'); continue } live.push(r) }; this.records = live
    const ordered = [...this.records].sort((a, b) => (b.importance + b.confidence) - (a.importance + a.confidence) || a.createdAt - b.createdAt); const drop = new Set()
    for (let i = 0; i < ordered.length; i++) { const keep = ordered[i]; if (drop.has(keep.id) || keep.status !== 'approved') continue; const kv = await this._recordVector(keep); for (let j = i + 1; j < ordered.length; j++) { const other = ordered[j]; if (drop.has(other.id) || other.status !== 'approved' || other.scope !== keep.scope || other.kind !== keep.kind) continue; if (other.topic && keep.topic && other.topic !== keep.topic) continue; const similar = other.hash === keep.hash || cosineSimilarity(kv, await this._recordVector(other, kv.length)) >= nearThreshold; if (!similar) continue; drop.add(other.id); merged++; keep.refs = [...new Set([...keep.refs, ...other.refs])]; keep.importance = Math.max(keep.importance, other.importance); keep.updatedAt = now; this._audit({ op: 'merge', id: other.id, into: keep.id, scope: keep.scope, source: other.source }); auditForget(other, 'merged-consolidate') } }
    for (const id of drop) droppedIds.push(id)
    if (drop.size) this.records = this.records.filter((r) => !drop.has(r.id)); if (droppedIds.length) for (const id of droppedIds) this._indexDelete(id); if (expired || merged) this._save(); return { removedExpired: expired, mergedDuplicates: merged, remaining: this.records.length }
  }
  export({ scope = null, includePending = false } = {}) { return this.records.filter((r) => (!scope || r.scope === scope) && (includePending || r.status === 'approved')).map((r) => ({ ...r })) }
  status() { const byScope = {}, byKind = {}; for (const r of this.records) { byScope[r.scope] = (byScope[r.scope] ?? 0) + 1; byKind[r.kind] = (byKind[r.kind] ?? 0) + 1 } return { records: this.records.length, approved: this.records.filter((r) => r.status === 'approved').length, pendingReview: this.records.filter((r) => r.status === 'pending_review').length, byScope, byKind, embedder: this.embedder.name ?? 'custom' } }
}
function clamp01(v, d) { return Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : d }
function round(v) { return Math.round(v * 10000) / 10000 }
