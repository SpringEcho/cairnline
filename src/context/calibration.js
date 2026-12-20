// SPDX-License-Identifier: MIT
// M2 gate G2: usage-validated calibration for the built-in CJK-aware token
// estimator. For each route+purpose pair, keep a rolling window of observed
// (provider actual input tokens / raw estimate) ratios and apply their median
// to future prompt estimates before budget reservation. No prompt content is
// stored; only ratios. The calibration file is plugin-owned data under the
// Cairnline data directory.

import fs from 'node:fs'
import path from 'node:path'

function clampNumber(value, min, max) {
  return Math.min(max, Math.max(min, value))
}

function median(values) {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid]
}

export class AdaptiveCalibration {
  /**
   * @param {{file?: string|null, window?: number, minSamples?: number, clampMin?: number, clampMax?: number, defaults?: Record<string, number>}} [options]
   */
  constructor(options = {}) {
    this.file = options.file ? path.resolve(options.file) : null
    this.window = Math.max(1, Math.floor(options.window ?? 40))
    this.minSamples = Math.max(1, Math.floor(options.minSamples ?? 3))
    this.clampMin = clampNumber(Number(options.clampMin ?? 0.5), 0.1, 5)
    this.clampMax = clampNumber(Number(options.clampMax ?? 2.0), this.clampMin, 10)
    /** @type {Record<string, number>} */
    this.defaults = { ...(options.defaults ?? {}) }
    /** @type {Map<string, number[]>} */
    this.groups = new Map()
    this.load()
  }

  /** @param {string} route @param {string} purpose */
  key(route, purpose) {
    return `${purpose}|${route}`
  }

  load() {
    if (!this.file || !fs.existsSync(this.file)) return
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'))
      const groups = parsed?.groups
      if (!groups || typeof groups !== 'object') return
      for (const [key, entry] of Object.entries(groups)) {
        const ratios = Array.isArray(entry) ? entry : Array.isArray(entry?.ratios) ? entry.ratios : []
        const clean = ratios.filter((value) => typeof value === 'number' && Number.isFinite(value) && value > 0).slice(-this.window)
        if (clean.length > 0) this.groups.set(key, clean)
      }
    } catch {
      // A corrupt calibration cache must never break the plugin; start empty.
      this.groups.clear()
    }
  }

  save() {
    if (!this.file) return
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true })
      const groups = {}
      for (const [key, ratios] of this.groups) groups[key] = { ratios: [...ratios] }
      const tmp = `${this.file}.${process.pid}.tmp`
      fs.writeFileSync(tmp, JSON.stringify({ version: 1, groups }, null, 2) + '\n', 'utf8')
      fs.renameSync(tmp, this.file)
    } catch {
      // Calibration persistence is best-effort; estimation still works in memory.
    }
  }

  /**
   * Current multiplier for a route+purpose.
   * @param {string} route
   * @param {string} purpose
   */
  factor(route, purpose) {
    const key = this.key(route, purpose)
    const ratios = this.groups.get(key) ?? []
    let factor = ratios.length >= this.minSamples ? median(ratios) : this.defaults[key] ?? 1
    factor = clampNumber(Number(factor), this.clampMin, this.clampMax)
    return factor
  }

  /**
   * Apply the current calibration factor to a raw prompt-token estimate.
   * @param {string} route @param {string} purpose @param {number} rawTokens
   */
  adjust(route, purpose, rawTokens) {
    const raw = Number(rawTokens)
    if (!Number.isFinite(raw) || raw <= 0) return 0
    return Math.round(raw * this.factor(route, purpose))
  }

  /**
   * Record one provider-usage observation, expressed as actual / raw-estimate.
   * @param {string} route @param {string} purpose @param {number} rawEstimatedPrompt @param {number} actualPrompt
   */
  observe(route, purpose, rawEstimatedPrompt, actualPrompt) {
    const est = Number(rawEstimatedPrompt)
    const act = Number(actualPrompt)
    if (!Number.isFinite(est) || !Number.isFinite(act) || est <= 0 || act <= 0) return
    const ratio = clampNumber(act / est, 0.25, 4)
    const key = this.key(route, purpose)
    const ratios = this.groups.get(key) ?? []
    ratios.push(ratio)
    while (ratios.length > this.window) ratios.shift()
    this.groups.set(key, ratios)
    this.save()
  }

  /** Diagnostic snapshot (no prompts or content; ratios only). */
  snapshot() {
    const out = {}
    for (const [key, ratios] of this.groups) {
      const [purpose, ...routeParts] = key.split('|')
      const route = routeParts.join('|')
      out[key] = {
        purpose,
        route,
        samples: ratios.length,
        factor: Number(this.factor(route, purpose).toFixed(4)),
        medianRatio: ratios.length ? Number(median(ratios).toFixed(4)) : null,
      }
    }
    return out
  }
}
