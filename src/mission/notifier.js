// SPDX-License-Identifier: MIT
// M3 HITL / conflict mission notification outbox (ADR-0062).
import fs from 'node:fs'
import path from 'node:path'

export class JsonlOutbox {
  constructor({ file }) { if (!file) throw new TypeError('JsonlOutbox requires file'); this.file = path.resolve(file) }
  async notify(event) { fs.mkdirSync(path.dirname(this.file), { recursive: true }); const entry = { at: Date.now(), ...event }; fs.appendFileSync(this.file, JSON.stringify(entry) + '\n', 'utf8'); return entry }
  list() { if (!fs.existsSync(this.file)) return []; return fs.readFileSync(this.file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) }
}

export class HttpNotifier {
  constructor({ url, token = null, timeoutMs = 5000, fetchImpl = fetch } = {}) { if (!url) throw new TypeError('HttpNotifier requires url'); this.url = url; this.token = token; this.timeoutMs = timeoutMs; this.fetchImpl = fetchImpl }
  async notify(event) {
    const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), this.timeoutMs)
    try {
      const headers = { 'content-type': 'application/json' }; if (this.token) headers.authorization = `Bearer ${this.token}`
      const res = await this.fetchImpl(this.url, { method: 'POST', headers, body: JSON.stringify({ at: Date.now(), ...event }), signal: controller.signal })
      if (!res.ok) { const e = new Error(`notification webhook failed: HTTP ${res.status}`); e.code = 'NOTIFY_FAILED'; throw e }
      return { ok: true, status: res.status }
    } finally { clearTimeout(timer) }
  }
}

export class CompositeNotifier {
  constructor(notifiers = []) { this.notifiers = notifiers.filter((n) => n && typeof n.notify === 'function') }
  async notify(event) { const results = []; for (const n of this.notifiers) results.push(await n.notify(event)); return results }
}
