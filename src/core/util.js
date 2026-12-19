// SPDX-License-Identifier: MIT
// Cairnline core utilities: stable JSON, hashing, ids, dotted-path access.

import { createHash, randomUUID } from 'node:crypto'

/**
 * Deterministic JSON serialization: object keys sorted recursively.
 * Used for argument digests and grant matching.
 * @param {unknown} value
 * @returns {string}
 */
export function stableStringify(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value) ?? 'null'
  }
  if (Array.isArray(value)) {
    return '[' + value.map((item) => stableStringify(item)).join(',') + ']'
  }
  const keys = Object.keys(value).sort()
  return '{' + keys.map((key) => JSON.stringify(key) + ':' + stableStringify(value[key])).join(',') + '}'
}

/**
 * @param {string} text
 * @returns {string} lowercase hex sha-256
 */
export function sha256Hex(text) {
  return createHash('sha256').update(text).digest('hex')
}

/**
 * Digest of tool arguments used by approval memory and audits.
 * @param {unknown} args
 * @returns {string}
 */
export function argsDigest(args) {
  return sha256Hex(stableStringify(args === undefined ? null : args))
}

/**
 * @param {string} prefix
 * @returns {string}
 */
export function newId(prefix) {
  return `${prefix}_${randomUUID().replaceAll('-', '').slice(0, 20)}`
}

/**
 * Read a dotted path (`a.b.0.c`) from a value. Returns undefined when absent.
 * @param {unknown} value
 * @param {string} path
 * @returns {unknown}
 */
export function getPath(value, path) {
  let cursor = value
  for (const segment of String(path).split('.')) {
    if (cursor === null || cursor === undefined) return undefined
    if (typeof cursor !== 'object') return undefined
    cursor = cursor[segment]
  }
  return cursor
}

/**
 * @param {unknown} value
 * @param {number} maxLength
 * @returns {string}
 */
export function brief(value, maxLength = 160) {
  let text
  if (typeof value === 'string') text = value
  else {
    try { text = JSON.stringify(value) } catch { text = String(value) }
  }
  if (text === undefined) text = String(value)
  text = text.replace(/\s+/g, ' ').trim()
  return text.length > maxLength ? text.slice(0, maxLength - 1) + '…' : text
}

/**
 * @param {unknown} value
 * @returns {boolean}
 */
export function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * Shallow-merge objects without mutating inputs.
 * @param {...Record<string, unknown>} parts
 * @returns {Record<string, unknown>}
 */
export function mergeDeep(...parts) {
  const out = {}
  for (const part of parts) {
    if (!isPlainObject(part)) continue
    for (const [key, value] of Object.entries(part)) {
      if (isPlainObject(value) && isPlainObject(out[key])) out[key] = mergeDeep(out[key], value)
      else if (value !== undefined) out[key] = value
    }
  }
  return out
}
