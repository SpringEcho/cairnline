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
}
