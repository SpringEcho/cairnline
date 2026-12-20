// SPDX-License-Identifier: MIT
// M4 memcore bridge (ADR-0072): read-only export of approved MemoryService
// records as JSONL consumable by memcore/read-only eval tooling. Never writes
// into memcore's database and never exports secrets (MemoryService already
// rejects them; defense in depth re-scans here).
import fs from 'node:fs'
import path from 'node:path'
import { containsSensitive, MEMORY_SENSITIVE_CODE } from './memory-service.js'

export class MemcoreBridge {
  constructor({ memoryService, file = null } = {}) { if (!memoryService || typeof memoryService.export !== 'function') throw new TypeError('MemcoreBridge requires memoryService'); this.memoryService = memoryService; this.file = file ? path.resolve(file) : null }
  /** @returns {{count:number, bytes:number, file:string|null, records:Array}} */
  exportReadOnly({ scope = null, includePending = false, file = this.file } = {}) {
    const records = this.memoryService.export({ scope, includePending }).map((r) => { const text = `${r.content}\n${r.summary}`; if (containsSensitive(text)) { const e = new Error('refusing to export sensitive memory record'); e.code = MEMORY_SENSITIVE_CODE; throw e } return { id: r.id, scope: r.scope, kind: r.kind, content: r.content, summary: r.summary, refs: r.refs, source: r.source, confidence: r.confidence, importance: r.importance, topic: r.topic, createdAt: r.createdAt, expiresAt: r.expiresAt } })
    const lines = records.map((r) => JSON.stringify({ type: 'cairnline.memory.export.v1', record: r, readOnly: true })).join('\n') + (records.length ? '\n' : '')
    if (file) { const target = path.resolve(file); fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(target, lines, 'utf8') }
    return { count: records.length, bytes: Buffer.byteLength(lines, 'utf8'), file: file ? path.resolve(file) : null, records }
  }
}
