// SPDX-License-Identifier: MIT
// M2 content-addressed artifact store (ADR-0018): blobs are stored under
// dir/sha256/<hex>; metadata under dir/meta/<hex>.json. Used for evidence,
// checkpoints and handoff attachments; references are `sha256:<hex>`.

import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

/** @param {string} ref */
export function normalizeArtifactRef(ref) {
  if (typeof ref !== 'string') return null
  const raw = ref.toLowerCase().startsWith('sha256:') ? ref.slice(7) : ref
  return /^[a-f0-9]{64}$/i.test(raw) ? raw.toLowerCase() : null
}

export class ArtifactStore {
  /** @param {{dir: string, clock?: () => number}} options */
  constructor(options = {}) {
    if (!options.dir) throw new TypeError('ArtifactStore requires dir')
    this.dir = path.resolve(options.dir)
    this.blobDir = path.join(this.dir, 'sha256')
    this.metaDir = path.join(this.dir, 'meta')
    this.clock = options.clock ?? Date.now
    this.maxAgeMs = Number.isFinite(options.maxAgeMs) ? options.maxAgeMs : null
    this.maxBytes = Number.isFinite(options.maxBytes) ? options.maxBytes : null
  }

  /**
   * Store bytes/text/JSON and return a content-addressed reference. Identical
   * content is deduplicated; writes are atomic (tmp + rename).
   */
  put(content, { mediaType = 'application/octet-stream' } = {}) {
    const buffer = Buffer.isBuffer(content) ? content : Buffer.from(typeof content === 'string' ? content : JSON.stringify(content), 'utf8')
    const hex = crypto.createHash('sha256').update(buffer).digest('hex')
    const ref = `sha256:${hex}`
    fs.mkdirSync(this.blobDir, { recursive: true })
    fs.mkdirSync(this.metaDir, { recursive: true })
    const blobPath = path.join(this.blobDir, hex)
    if (!fs.existsSync(blobPath)) {
      const tmp = `${blobPath}.${process.pid}.${Date.now()}.tmp`
      fs.writeFileSync(tmp, buffer)
      fs.renameSync(tmp, blobPath)
    }
    const metaPath = path.join(this.metaDir, `${hex}.json`)
    if (!fs.existsSync(metaPath)) {
      const meta = { ref, hex, size: buffer.length, mediaType, createdAt: this.clock() }
      const tmp = `${metaPath}.${process.pid}.tmp`
      fs.writeFileSync(tmp, JSON.stringify(meta, null, 2) + '\n', 'utf8')
      fs.renameSync(tmp, metaPath)
    }
    return { ref, hex, size: buffer.length, mediaType, path: blobPath }
  }

  /** @param {string} ref */
  get(ref) {
    const hex = normalizeArtifactRef(ref)
    if (!hex) return null
    const p = path.join(this.blobDir, hex)
    return fs.existsSync(p) ? fs.readFileSync(p) : null
  }

  /** Verify blob exists and its bytes still hash to the referenced digest. */
  verify(ref) {
    const hex = normalizeArtifactRef(ref)
    if (!hex) return false
    const p = path.join(this.blobDir, hex)
    if (!fs.existsSync(p)) return false
    try {
      const actual = crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex')
      return actual === hex
    } catch { return false }
  }

  has(ref) {
    const hex = normalizeArtifactRef(ref)
    if (!hex) return false
    return fs.existsSync(path.join(this.blobDir, hex))
  }

  list() {
    if (!fs.existsSync(this.blobDir)) return []
    return fs.readdirSync(this.blobDir)
      .filter((name) => /^[a-f0-9]{64}$/.test(name))
      .map((hex) => {
        const blobPath = path.join(this.blobDir, hex)
        let size = 0; let createdAt = null; let mediaType = null
        try { const stat = fs.statSync(blobPath); size = stat.size; createdAt = stat.mtimeMs } catch { /* ignore */ }
        try { const meta = JSON.parse(fs.readFileSync(path.join(this.metaDir, `${hex}.json`), 'utf8')); mediaType = meta.mediaType ?? null; createdAt = meta.createdAt ?? createdAt } catch { /* ignore */ }
        return { ref: `sha256:${hex}`, hex, size, mediaType, createdAt }
    })
  }

  /** Aggregate storage stats across blobs and metadata. */
  stats() {
    const items = this.list()
    const totalBytes = items.reduce((sum, item) => sum + Number(item.size || 0), 0)
    const times = items.map((item) => item.createdAt).filter((t) => Number.isFinite(t))
    return {
      count: items.length, totalBytes,
      oldestCreatedAt: times.length ? Math.min(...times) : null,
      newestCreatedAt: times.length ? Math.max(...times) : null,
      maxAgeMs: this.maxAgeMs, maxBytes: this.maxBytes,
    }
  }

  /** Delete one artifact blob and its metadata. */
  delete(ref) {
    const hex = normalizeArtifactRef(ref)
    if (!hex) return false
    let removed = false
    for (const target of [path.join(this.blobDir, hex), path.join(this.metaDir, `${hex}.json`)]) {
      if (fs.existsSync(target)) { fs.rmSync(target, { force: true }); removed = true }
    }
    return removed
  }

  /**
   * Garbage-collect artifacts by age and/or total-byte quota. Expired items
   * (now - createdAt > maxAgeMs) are removed first; then oldest remaining
   * items are removed until totalBytes <= maxBytes. Caller is responsible for
   * not collecting artifacts still referenced by live checkpoints/evidence.
   * @param {{maxAgeMs?: number, maxBytes?: number, now?: number, dryRun?: boolean}} [options]
   */
  gc(options = {}) {
    const maxAgeMs = Number.isFinite(options.maxAgeMs) ? options.maxAgeMs : this.maxAgeMs
    const maxBytes = Number.isFinite(options.maxBytes) ? options.maxBytes : this.maxBytes
    const now = Number.isFinite(options.now) ? options.now : this.clock()
    const dryRun = options.dryRun === true
    let items = this.list()
    const removedSet = new Set()
    let freedBytes = 0
    if (maxAgeMs !== null && maxAgeMs >= 0) {
      for (const item of items) {
        if (Number.isFinite(item.createdAt) && now - item.createdAt > maxAgeMs) {
          removedSet.add(item.ref); freedBytes += Number(item.size || 0)
        }
      }
    }
    let remaining = items.filter((item) => !removedSet.has(item.ref))
    if (maxBytes !== null && maxBytes >= 0) {
      let total = remaining.reduce((sum, item) => sum + Number(item.size || 0), 0)
      const oldestFirst = [...remaining].sort((a, b) => {
        const ta = Number.isFinite(a.createdAt) ? a.createdAt : -Infinity
        const tb = Number.isFinite(b.createdAt) ? b.createdAt : -Infinity
        if (ta !== tb) return ta - tb
        return a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : 0
      })
      for (const item of oldestFirst) {
        if (total <= maxBytes) break
        removedSet.add(item.ref); freedBytes += Number(item.size || 0); total -= Number(item.size || 0)
      }
    }
    const removed = [...removedSet]
    if (!dryRun) for (const ref of removed) this.delete(ref)
    const remainingItems = dryRun ? items.filter((item) => !removedSet.has(item.ref)) : this.list()
    const remainingBytes = remainingItems.reduce((sum, item) => sum + Number(item.size || 0), 0)
    return { removed, removedCount: removed.length, freedBytes, remainingBytes, remainingCount: remainingItems.length, dryRun, maxAgeMs, maxBytes, now }
  }
}
