// SPDX-License-Identifier: MIT
// Append-only JSONL event log: the source of truth for Cairnline-owned state.
// Events are written as one JSON object per line and fsynced before append() returns.

import fs from 'node:fs'
import path from 'node:path'
import { newId } from './util.js'

/**
 * @typedef {object} LogEvent
 * @property {number} seq - 1-based monotonic sequence number
 * @property {string} id - unique event id
 * @property {number} time - epoch milliseconds
 * @property {string} type - event type (namespaced by the owning module)
 * @property {unknown} data - JSON payload
 */

/**
 * Parse JSONL text into events. A trailing line without a newline that is not
 * valid JSON is treated as an incomplete crash tail and ignored. Any other
 * corruption throws, because silently dropping committed history is worse.
 * @param {string} text
 * @returns {{events: LogEvent[], droppedTail: boolean}}
 */
export function parseJsonlEvents(text) {
  const events = []
  const lines = text.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (line.length === 0) continue
    const isLast = i === lines.length - 1
    let obj
    try {
      obj = JSON.parse(line)
    } catch (error) {
      if (isLast) return { events, droppedTail: true }
      throw new Error(`corrupt JSONL at line ${i + 1}: ${error.message}`)
    }
    if (!obj || typeof obj !== 'object' || typeof obj.type !== 'string' || typeof obj.seq !== 'number') {
      throw new Error(`invalid JSONL event at line ${i + 1}`)
    }
    events.push(obj)
  }
  return { events, droppedTail: false }
}

export class JsonlLog {
  /**
   * @param {string} filePath
   * @param {{now?: () => number, fsync?: boolean}} [options]
   */
  constructor(filePath, options = {}) {
    this.filePath = path.resolve(filePath)
    this.now = options.now ?? Date.now
    this.fsync = options.fsync !== false
    this._lastSeq = 0
    this._events = null
  }

  /** Read all committed events from disk. */
  read() {
    if (!fs.existsSync(this.filePath)) return []
    const { events } = parseJsonlEvents(fs.readFileSync(this.filePath, 'utf8'))
    return events
  }

  /** @returns {number} last committed sequence number */
  get lastSeq() {
    this._ensureLoaded()
    return this._lastSeq
  }

  _ensureLoaded() {
    if (this._events !== null) return
    const events = this.read()
    this._events = events
    this._lastSeq = events.length === 0 ? 0 : events[events.length - 1].seq
  }

  /** In-memory committed events; a copy is returned to callers. */
  events() {
    this._ensureLoaded()
    return this._events.slice()
  }

  /**
   * Append one event durably.
   * @param {string} type
   * @param {unknown} data
   * @returns {LogEvent}
   */
  append(type, data) {
    this._ensureLoaded()
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true })
    const event = { seq: this._lastSeq + 1, id: newId('evt'), time: this.now(), type, data }
    const line = JSON.stringify(event) + '\n'
    const fd = fs.openSync(this.filePath, 'a')
    try {
      fs.writeSync(fd, line, null, 'utf8')
      if (this.fsync) fs.fsyncSync(fd)
    } finally {
      fs.closeSync(fd)
    }
    this._events.push(event)
    this._lastSeq = event.seq
    return event
  }

  /**
   * Replay committed events from disk through a reducer.
   * @template T
   * @param {(state: T, event: LogEvent) => T} reducer
   * @param {T} initial
   * @returns {T}
   */
  fold(reducer, initial) {
    let state = initial
    for (const event of this.read()) state = reducer(state, event)
    return state
  }

  /**
   * Compact rewrite helper for tests/admin: atomically replace the file. Not
   * used on the hot path; append remains the only normal writer.
   * @param {LogEvent[]} events
   */
  replaceAll(events) {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true })
    const tmp = `${this.filePath}.${process.pid}.tmp`
    const text = events.map((e) => JSON.stringify(e)).join('\n') + (events.length ? '\n' : '')
    fs.writeFileSync(tmp, text, 'utf8')
    fs.renameSync(tmp, this.filePath)
    this._events = events.slice()
    this._lastSeq = events.length === 0 ? 0 : events[events.length - 1].seq
  }
}
