// SPDX-License-Identifier: MIT
// M4 SQLite FTS5 lexical index for MemoryService (ADR-0075). Node built-in
// node:sqlite; FTS5 table mirrors approved memory records and provides BM25
// ranking for hybrid recall. Rebuildable derived cache (JSON store remains the
// authoritative memory store).
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { tokenize } from './embeddings.js'

export class SqliteMemoryIndex {
  constructor({ dbPath } = {}) {
    if (!dbPath) throw new TypeError('SqliteMemoryIndex requires dbPath'); this.dbPath = path.resolve(dbPath); fs.mkdirSync(path.dirname(this.dbPath), { recursive: true })
    this.db = new DatabaseSync(this.dbPath); this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;')
    this.db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(id UNINDEXED, scope UNINDEXED, kind UNINDEXED, content, summary, tokenize='unicode61');`)
    this._clear = this.db.prepare('DELETE FROM memory_fts'); this._insert = this.db.prepare('INSERT INTO memory_fts(id,scope,kind,content,summary) VALUES (?,?,?,?,?)')
    this._search = this.db.prepare('SELECT id, scope, bm25(memory_fts) AS rank FROM memory_fts WHERE memory_fts MATCH ? ORDER BY rank LIMIT ?')
  }
  /** Replace the FTS mirror with current records (approved + pending; recall filters). */
  sync(records = []) {
    this.db.exec('BEGIN IMMEDIATE'); try { this._clear.run(); let n = 0; for (const r of records) { if (!r || !r.id) continue; this._insert.run(String(r.id), String(r.scope ?? ''), String(r.kind ?? ''), String(r.content ?? ''), String(r.summary ?? '')); n++ } this.db.exec('COMMIT'); return n } catch (e) { try { this.db.exec('ROLLBACK') } catch {}; throw e }
  }
  _query(query) { const tokens = [...new Set(tokenize(query))].filter((t) => t && !t.startsWith('2:') && !t.startsWith('3:')).slice(0, 24); const extra = [...new Set(tokenize(query))].filter((t) => t.startsWith('2:')).slice(0, 12); const all = [...new Set([...tokens, ...extra])]; if (!all.length) return null; return all.map((t) => `"${String(t).replace(/"/g, '""')}"`).join(' OR ') }
  search(query, { scope = null, scopes = null, limit = 50, includeGlobal = true } = {}) {
    const q = this._query(query); if (!q) return []; let rows; try { rows = this._search.all(q, Math.max(limit * 4, 100)) } catch { return [] }
    const allowed = new Set(Array.isArray(scopes) ? scopes : scope ? (scope !== 'global' && includeGlobal ? [scope, 'global'] : [scope]) : null); return rows.filter((r) => !allowed || allowed.has(r.scope)).sort((a, b) => a.rank - b.rank).slice(0, limit).map((r, i) => ({ id: r.id, scope: r.scope, bm25: r.rank, rank: i + 1 }))
  }
  count() { try { return this.db.prepare('SELECT count(*) AS n FROM memory_fts').get().n } catch { return 0 } }
  close() { try { this.db.close() } catch {} }
}
