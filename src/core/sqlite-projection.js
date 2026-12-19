// SPDX-License-Identifier: MIT
// SQLite (WAL) derived projection for JSONL event logs. The projection is a
// cache: it can be dropped and rebuilt from the log at any time (ADR-0002).

import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export class SqliteProjection {
  /**
   * @param {string} dbPath
   * @param {{log?: import('./jsonl-log.js').JsonlLog, namespace?: string}} [options]
   */
  constructor(dbPath, options = {}) {
    this.dbPath = path.resolve(dbPath)
    this.namespace = options.namespace ?? 'events'
    fs.mkdirSync(path.dirname(this.dbPath), { recursive: true })
    this.db = new DatabaseSync(this.dbPath)
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;')
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS projection_events (
        namespace TEXT NOT NULL,
        seq INTEGER NOT NULL,
        time INTEGER NOT NULL,
        type TEXT NOT NULL,
        data TEXT NOT NULL,
        PRIMARY KEY (namespace, seq)
      );
      CREATE TABLE IF NOT EXISTS projection_meta (
        namespace TEXT PRIMARY KEY,
        last_seq INTEGER NOT NULL
      );
    `)
    this._insert = this.db.prepare(
      'INSERT OR REPLACE INTO projection_events (namespace, seq, time, type, data) VALUES (?, ?, ?, ?, ?)'
    )
    this._setMeta = this.db.prepare(
      'INSERT OR REPLACE INTO projection_meta (namespace, last_seq) VALUES (?, ?)'
    )
    this._getMeta = this.db.prepare('SELECT last_seq FROM projection_meta WHERE namespace = ?')
    if (options.log) this.rebuild(options.log)
  }

  /** @param {import('./jsonl-log.js').LogEvent} event */
  ingest(event) {
    this._insert.run(this.namespace, event.seq, event.time, event.type, JSON.stringify(event.data))
    return event.seq
  }

  /**
   * Rebuild this namespace's projection from the authoritative log.
   * @param {import('./jsonl-log.js').JsonlLog} log
   */
  rebuild(log) {
    const events = log.read()
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.db.prepare('DELETE FROM projection_events WHERE namespace = ?').run(this.namespace)
      for (const event of events) {
        this._insert.run(this.namespace, event.seq, event.time, event.type, JSON.stringify(event.data))
      }
      this._setMeta.run(this.namespace, events.length === 0 ? 0 : events[events.length - 1].seq)
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    return { events: events.length, lastSeq: events.length === 0 ? 0 : events[events.length - 1].seq }
  }

  lastSeq() {
    const row = this._getMeta.get(this.namespace)
    return row ? Number(row.last_seq) : 0
  }

  /**
   * @param {{type?: string, sinceSeq?: number}} [filter]
   * @returns {Array<{seq:number,time:number,type:string,data:unknown}>}
   */
  query(filter = {}) {
    const where = ['namespace = ?']
    const params = [this.namespace]
    if (filter.type !== undefined) { where.push('type = ?'); params.push(filter.type) }
    if (filter.sinceSeq !== undefined) { where.push('seq > ?'); params.push(filter.sinceSeq) }
    const rows = this.db.prepare(
      `SELECT seq, time, type, data FROM projection_events WHERE ${where.join(' AND ')} ORDER BY seq ASC`
    ).all(...params)
    return rows.map((row) => ({
      seq: Number(row.seq), time: Number(row.time), type: row.type, data: JSON.parse(row.data),
    }))
  }

  close() {
    this.db.close()
  }
}
