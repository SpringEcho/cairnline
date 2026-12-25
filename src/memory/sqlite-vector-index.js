// SPDX-License-Identifier: MIT
// M4 SQLite persistent vector index for MemoryService (ADR-0089). Node built-in
// node:sqlite (DatabaseSync) stores Float32 passage vectors as BLOBs and does
// brute-force cosine search: a local, dependency-free equivalent of sqlite-vec
// for the memory scale (hundreds to low thousands of records). This table is a
// rebuildable derived cache; records.json stays the authoritative store.
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'

const ENGINE = 'sqlite-blob-cosine'
const SQLITE_UNAVAILABLE_CODE = 'SQLITE_UNAVAILABLE'
const DIM_MISMATCH_CODE = 'VECTOR_DIM_MISMATCH'
const INVALID_VECTOR_CODE = 'VECTOR_INVALID'

function loadBuiltinDatabaseSync() {
  try { const m = process.getBuiltinModule?.('node:sqlite'); if (typeof m?.DatabaseSync === 'function') return m.DatabaseSync } catch { /* fall through */ }
  try { const require = createRequire(import.meta.url); const m = require('node:sqlite'); if (typeof m?.DatabaseSync === 'function') return m.DatabaseSync } catch { /* unavailable */ }
  return null
}
const DEFAULT_DATABASE_SYNC = loadBuiltinDatabaseSync()

const positiveInt = (v) => Number.isInteger(v) && v > 0
const invalidVector = (msg) => Object.assign(new TypeError(`SqliteVectorIndex ${msg}`), { code: INVALID_VECTOR_CODE })
const dimMismatch = (got, expected) => Object.assign(new Error(`vector dimension ${got} does not match index dimension ${expected}; call reset({ modelKey, dim }) to rebuild the index`), { code: DIM_MISMATCH_CODE, dim: got, expected })

/** Coerce an array-like of finite numbers into a Float32Array (the storage representation). */
function toFloat32(vector, what = 'vector') {
  let f
  if (vector instanceof Float32Array) f = vector
  else if (Array.isArray(vector) || ArrayBuffer.isView(vector)) f = Float32Array.from(vector)
  else if (vector != null && typeof vector[Symbol.iterator] === 'function') f = Float32Array.from(vector)
  else throw invalidVector(`${what} must be an array-like of finite numbers`)
  if (!f.length) throw invalidVector(`${what} must not be empty`)
  for (let i = 0; i < f.length; i++) if (!Number.isFinite(f[i])) throw invalidVector(`${what} contains a non-finite value at index ${i}`)
  return f
}
const toBlob = (f) => Buffer.from(f.buffer, f.byteOffset, f.byteLength)
function fromBlob(blob, dim) {
  if (!blob || !positiveInt(dim)) return null
  const bytes = blob instanceof Uint8Array ? blob : new Uint8Array(blob)
  if (bytes.byteLength !== dim * 4) return null
  const out = new Float32Array(dim); new Uint8Array(out.buffer).set(bytes); return out
}
const norm = (v) => { let n = 0; for (let i = 0; i < v.length; i++) n += v[i] * v[i]; return Math.sqrt(n) }
function cosineWithNorm(a, b, aNorm) {
  let dot = 0, nb = 0
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; nb += b[i] * b[i] }
  if (!(aNorm > 0) || !(nb > 0)) return 0
  const s = dot / (aNorm * Math.sqrt(nb))
  return Number.isFinite(s) ? Math.max(-1, Math.min(1, s)) : 0
}

export class SqliteVectorIndex {
  /**
   * @param {object} options
   * @param {string} options.dbPath SQLite file (created with its parent directory if missing)
   * @param {string|null} [options.modelKey] embedding model identity the caller will write/read with
   * @param {number|null} [options.dim] expected embedding dimension of the caller
   * @param {Function} [options.DatabaseSync] injection seam (defaults to node:sqlite DatabaseSync; null simulates an unavailable driver)
   */
  constructor({ dbPath, modelKey = null, dim = null, DatabaseSync: Driver } = {}) {
    if (!dbPath) throw new TypeError('SqliteVectorIndex requires dbPath')
    if (dim != null && !positiveInt(dim)) throw new TypeError('SqliteVectorIndex dim must be a positive integer')
    const Impl = Driver === undefined ? DEFAULT_DATABASE_SYNC : Driver
    if (typeof Impl !== 'function') throw Object.assign(new Error('SqliteVectorIndex requires the Node.js built-in node:sqlite module (DatabaseSync), which is unavailable in this runtime; use Node >= 22.5 or inject a compatible DatabaseSync implementation'), { code: SQLITE_UNAVAILABLE_CODE })
    this.engine = ENGINE
    this.dbPath = path.resolve(dbPath)
    this._closed = false
    this._stmts = new Map()
    fs.mkdirSync(path.dirname(this.dbPath), { recursive: true })
    try { this.db = new Impl(this.dbPath) } catch (error) { throw Object.assign(new Error(`SqliteVectorIndex failed to open ${this.dbPath}: ${error?.message ?? error}`), { code: 'VECTOR_INDEX_OPEN_FAILED', cause: error }) }
    try {
      this.db.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;')
      this.db.exec('CREATE TABLE IF NOT EXISTS vectors (id TEXT PRIMARY KEY, scope TEXT, kind TEXT, dim INTEGER, vector BLOB NOT NULL, updatedAt INTEGER);')
      this.db.exec('CREATE INDEX IF NOT EXISTS vectors_scope_idx ON vectors(scope); CREATE INDEX IF NOT EXISTS vectors_kind_idx ON vectors(kind); CREATE INDEX IF NOT EXISTS vectors_dim_idx ON vectors(dim);')
      this.db.exec('CREATE TABLE IF NOT EXISTS vector_meta (key TEXT PRIMARY KEY, value TEXT);')
    } catch (error) { try { this.db.close() } catch { /* ignore */ }; throw Object.assign(new Error(`SqliteVectorIndex failed to initialise ${this.dbPath}: ${error?.message ?? error}`), { code: 'VECTOR_INDEX_INIT_FAILED', cause: error }) }
    this._stored = this._readMeta()
    // Caller-provided identity wins; otherwise adopt whatever the table already records.
    this.modelKey = modelKey != null ? String(modelKey) : this._stored.modelKey
    this.dim = dim != null ? dim : this._stored.dim
    if (this.count() === 0) { try { this._tx(() => this._writeMeta()) } catch (error) { try { this.db.close() } catch { /* ignore */ }; throw Object.assign(new Error(`SqliteVectorIndex failed to initialise ${this.dbPath}: ${error?.message ?? error}`), { code: 'VECTOR_INDEX_INIT_FAILED', cause: error }) } }
  }

  _stmt(sql) { let s = this._stmts.get(sql); if (!s) { s = this.db.prepare(sql); this._stmts.set(sql, s) } return s }
  _tx(fn) { this.db.exec('BEGIN IMMEDIATE'); try { const r = fn(); this.db.exec('COMMIT'); return r } catch (e) { try { this.db.exec('ROLLBACK') } catch { /* ignore */ }; throw e } }
  _readMeta() {
    const out = { modelKey: null, dim: null }
    try {
      for (const row of this._stmt('SELECT key, value FROM vector_meta').all()) {
        if (row.key === 'modelKey') out.modelKey = row.value == null ? null : String(row.value)
        else if (row.key === 'dim') { const n = Number(row.value); out.dim = positiveInt(n) ? n : null }
      }
    } catch { /* closed or unreadable meta: treat as unknown identity */ }
    return out
  }
  _writeMeta() {
    const set = this._stmt('INSERT INTO vector_meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    const del = this._stmt('DELETE FROM vector_meta WHERE key = ?')
    if (this.modelKey != null) set.run('modelKey', String(this.modelKey)); else del.run('modelKey')
    if (this.dim != null) set.run('dim', String(this.dim)); else del.run('dim')
    set.run('updatedAt', String(Date.now()))
    this._stored = { modelKey: this.modelKey ?? null, dim: this.dim ?? null }
  }
  /** True when persisted rows were written by another model/dim and must be ignored until rebuilt. */
  _staleInfo() {
    const count = this.count()
    if (!count) return { stale: false, reason: null, count: 0 }
    const stored = this._stored ?? { modelKey: null, dim: null }
    if (this.modelKey != null && stored.modelKey != null && String(this.modelKey) !== String(stored.modelKey)) return { stale: true, reason: 'model-mismatch', count }
    if (this.dim != null && stored.dim != null && this.dim !== stored.dim) return { stale: true, reason: 'dim-mismatch', count }
    return { stale: false, reason: null, count }
  }
  _decodeRow(row) {
    if (!row) return null
    const dim = Number(row.dim)
    if (this.dim != null && dim !== this.dim) return null
    if (this.modelKey != null && this._stored?.modelKey != null && String(this.modelKey) !== String(this._stored.modelKey)) return null
    return fromBlob(row.vector, dim)
  }

  /**
   * Declare the identity/dimension this caller embeds with. A mismatch against
   * rows already on disk marks them stale (ignored by get/search); they are
   * dropped and replaced on the first upsert that rebuilds the table. On an
   * empty table the recorded identity is simply updated.
   */
  configure({ modelKey, dim } = {}) {
    if (dim != null && !positiveInt(dim)) throw new TypeError('SqliteVectorIndex dim must be a positive integer')
    if (modelKey != null) this.modelKey = String(modelKey)
    if (dim != null) this.dim = dim
    if (this.count() === 0) this._tx(() => this._writeMeta())
    return this.status()
  }

  /** Drop every persisted vector and record the given identity (caller-triggered rebuild). */
  reset({ modelKey = this.modelKey, dim = this.dim } = {}) {
    if (dim != null && !positiveInt(dim)) throw new TypeError('SqliteVectorIndex dim must be a positive integer')
    if (modelKey != null) modelKey = String(modelKey)
    const removed = this.count()
    this._tx(() => { this._stmt('DELETE FROM vectors').run(); this.modelKey = modelKey ?? null; this.dim = dim ?? null; this._writeMeta() })
    return removed
  }

  /**
   * Mirror the record set into the table: delete vectors whose id no longer
   * exists, refresh scope/kind of retained ids, and store vectors for records
   * that carry one (r.vector). Records without a vector keep their existing row
   * (or stay missing until a later upsert). Returns the remaining row count.
   */
  sync(records = []) {
    const list = Array.isArray(records) ? records : []
    const byId = new Map()
    for (const r of list) if (r && r.id != null) byId.set(String(r.id), r)
    for (const [id, r] of byId) {
      if (r.vector == null) continue
      try { this.upsert(id, { scope: r.scope, kind: r.kind, vector: r.vector, updatedAt: r.updatedAt ?? Date.now() }) } catch (error) { if (error?.code !== DIM_MISMATCH_CODE && error?.code !== INVALID_VECTOR_CODE) throw error }
    }
    this._tx(() => {
      const existing = this._stmt('SELECT id, scope, kind FROM vectors').all()
      const del = this._stmt('DELETE FROM vectors WHERE id = ?')
      const touch = this._stmt('UPDATE vectors SET scope = ?, kind = ? WHERE id = ?')
      for (const row of existing) {
        const id = String(row.id); const r = byId.get(id)
        if (!r) { del.run(id); continue }
        const scope = String(r.scope ?? ''), kind = String(r.kind ?? '')
        if (row.scope !== scope || row.kind !== kind) touch.run(scope, kind, id)
      }
    })
    return this.count()
  }

  /**
   * Insert or replace one Float32 vector. Throws VECTOR_DIM_MISMATCH when the
   * vector length differs from the active dimension (MemoryService catches it,
   * calls reset with the new dim and retries). If rows from an old identity are
   * stale, the first matching upsert clears them and becomes the rebuild seed.
   */
  upsert(id, { scope = '', kind = '', vector, updatedAt = Date.now() } = {}) {
    if (id == null) throw new TypeError('SqliteVectorIndex.upsert requires id')
    const v = toFloat32(vector)
    if (this._staleInfo().stale) {
      if (this.dim != null && v.length !== this.dim) throw dimMismatch(v.length, this.dim)
      this.reset({ modelKey: this.modelKey, dim: v.length })
    } else if (this.dim == null) {
      if (this.count() > 0) this.reset({ modelKey: this.modelKey, dim: v.length })
      else { this.dim = v.length; this._tx(() => this._writeMeta()) }
    } else if (v.length !== this.dim) {
      throw dimMismatch(v.length, this.dim)
    }
    this._stmt('INSERT INTO vectors(id, scope, kind, dim, vector, updatedAt) VALUES (?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET scope=excluded.scope, kind=excluded.kind, dim=excluded.dim, vector=excluded.vector, updatedAt=excluded.updatedAt')
      .run(String(id), String(scope ?? ''), String(kind ?? ''), v.length, toBlob(v), Number.isFinite(updatedAt) ? updatedAt : Date.now())
    return true
  }

  /** @returns {Float32Array|null} null when missing, stale (model/dim mismatch) or corrupt. */
  get(id) {
    if (id == null) return null
    try {
      if (this._staleInfo().stale) return null
      return this._decodeRow(this._stmt('SELECT dim, vector FROM vectors WHERE id = ?').get(String(id)))
    } catch { return null }
  }

  /** @returns {Map<string, Float32Array>} only ids that resolve to a usable vector. */
  getMany(ids) {
    const out = new Map()
    if (!ids || typeof ids[Symbol.iterator] !== 'function') return out
    try {
      if (this._staleInfo().stale) return out
      const stmt = this._stmt('SELECT dim, vector FROM vectors WHERE id = ?')
      for (const id of ids) {
        if (id == null) continue
        const v = this._decodeRow(stmt.get(String(id)))
        if (v) out.set(String(id), v)
      }
    } catch { /* return whatever resolved */ }
    return out
  }

  /**
   * Brute-force cosine similarity against persisted vectors (O(n) per query).
   * Filters: `scopes` array (exact set), else `scope` (non-global scopes include
   * 'global' when includeGlobal is true), else all scopes except 'global' when
   * includeGlobal is false. `kinds`/`allowedIds` are exact-set filters ([] admits
   * nothing). Records whose dim does not match the query are skipped, as are all
   * rows while the index is stale. Returns [{ id, score }] sorted by score desc.
   */
  search(queryVector, { scope = null, scopes = null, limit = 50, includeGlobal = true, kinds = null, allowedIds = null } = {}) {
    let q
    try { q = toFloat32(queryVector, 'queryVector') } catch { return [] }
    try {
      if (this._staleInfo().stale) return []
      if (this.dim != null && q.length !== this.dim) return []
      const max = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 50
      if (!max) return []
      let allowed = null
      if (Array.isArray(scopes)) allowed = new Set(scopes.map(String))
      else if (scope) allowed = new Set((scope !== 'global' && includeGlobal ? [scope, 'global'] : [scope]).map(String))
      const excludeGlobal = !allowed && includeGlobal === false
      const kindSet = Array.isArray(kinds) ? new Set(kinds.map(String)) : null
      const idSet = allowedIds == null ? null : new Set(Array.from(allowedIds, String))
      if ((allowed && allowed.size === 0) || (kindSet && kindSet.size === 0) || (idSet && idSet.size === 0)) return []
      let sql = 'SELECT id, scope, kind, dim, vector FROM vectors WHERE dim = ?'
      const params = [q.length]
      if (allowed) { sql += ` AND scope IN (${[...allowed].map(() => '?').join(',')})`; params.push(...allowed) }
      else if (excludeGlobal) sql += " AND scope <> 'global'"
      if (kindSet) { sql += ` AND kind IN (${[...kindSet].map(() => '?').join(',')})`; params.push(...kindSet) }
      const rows = this._stmt(sql).all(...params)
      const qNorm = norm(q)
      const hits = []
      for (const row of rows) {
        const id = String(row.id)
        if (idSet && !idSet.has(id)) continue
        const v = fromBlob(row.vector, Number(row.dim))
        if (!v || v.length !== q.length) continue
        hits.push({ id, score: cosineWithNorm(q, v, qNorm) })
      }
      hits.sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      return hits.slice(0, max)
    } catch { return [] }
  }

  delete(id) {
    if (id == null) return false
    try { return Number(this._stmt('DELETE FROM vectors WHERE id = ?').run(String(id)).changes) > 0 } catch { return false }
  }

  count() { try { return Number(this._stmt('SELECT count(*) AS n FROM vectors').get().n) } catch { return 0 } }

  ids() { try { return this._stmt('SELECT id FROM vectors ORDER BY id').all().map((r) => String(r.id)) } catch { return [] } }

  /** Record count, active + stored dim/model identity, staleness and per-dim row counts. */
  status() {
    const stored = this._stored ?? { modelKey: null, dim: null }
    let count = 0, maxUpdatedAt = null
    const dims = {}
    try {
      count = this.count()
      for (const row of this._stmt('SELECT dim, count(*) AS n FROM vectors GROUP BY dim').all()) dims[String(row.dim)] = Number(row.n)
      const m = this._stmt('SELECT max(updatedAt) AS m FROM vectors').get(); maxUpdatedAt = m?.m ?? null
    } catch { /* closed: report identity only */ }
    const info = count ? this._staleInfo() : { stale: false, reason: null }
    return {
      engine: ENGINE, dbPath: this.dbPath, closed: this._closed === true,
      count, dim: this.dim ?? null, modelKey: this.modelKey ?? null,
      storedModelKey: stored.modelKey ?? null, storedDim: stored.dim ?? null,
      stale: info.stale === true, staleReason: info.reason ?? null, staleCount: info.stale ? count : 0,
      dims, maxUpdatedAt,
    }
  }

  close() {
    if (this._closed) return
    this._closed = true
    try { this._stmts.clear() } catch { /* ignore */ }
    try { this.db.close() } catch { /* already closed */ }
  }
}
