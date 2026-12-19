// SPDX-License-Identifier: MIT
// Progressive tool disclosure: index every tool cheaply, expose only a core
// set by default, and let the model search/activate relevant definitions by
// natural-language intent. Pure ranking helpers are separated from the DSH
// runtime wiring so they can be tested without a host.

/** @param {string} text */
export function queryTerms(text) {
  const terms = new Set()
  const lower = String(text ?? '').toLowerCase()
  for (const m of lower.matchAll(/[a-z0-9][a-z0-9_.-]*/g)) {
    if (m[0].length >= 2) terms.add(m[0])
  }
  // CJK bigrams give useful lexical recall without a segmenter.
  const cjk = lower.replace(/[^\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]+/g, ' ')
  for (const chunk of cjk.split(/\s+/)) {
    if (!chunk) continue
    if (chunk.length === 1) terms.add(chunk)
    for (let i = 0; i < chunk.length - 1; i++) terms.add(chunk.slice(i, i + 2))
  }
  return [...terms]
}

/**
 * Score one tool against query terms using its compact index entry.
 * @param {{name: string, description?: string}} tool
 * @param {string[]} terms
 */
export function scoreTool(tool, terms) {
  const name = String(tool.name ?? '').toLowerCase()
  const desc = String(tool.description ?? '').toLowerCase()
  let score = 0
  for (const term of terms) {
    if (name === term) score += 12
    else if (name.includes(term)) score += 5
    if (desc.includes(term)) score += 1
  }
  return score
}

/**
 * @param {{name:string, description?:string}[]} tools
 * @param {string} query
 * @param {{limit?: number, exclude?: Iterable<string>}} [options]
 */
export function searchTools(tools, query, options = {}) {
  const exclude = new Set(options.exclude ?? [])
  const terms = queryTerms(query)
  const limit = options.limit ?? 8
  return tools
    .filter((tool) => !exclude.has(tool.name))
    .map((tool) => ({ name: tool.name, description: firstLine(tool.description), score: scoreTool(tool, terms) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
    .slice(0, limit)
}

/**
 * Choose the tools exposed for a query: always the core set, plus the best
 * matching non-core tools. Empty query yields core only.
 * @param {{name:string, description?:string}[]} tools
 * @param {string} query
 * @param {{core?: string[], limit?: number}} [options]
 */
export function selectToolsForQuery(tools, query, options = {}) {
  const known = new Set(tools.map((tool) => tool.name))
  const core = (options.core ?? []).filter((name) => known.has(name))
  const limit = options.limit ?? 8
  const matches = queryTerms(query).length === 0
    ? []
    : searchTools(tools, query, { limit, exclude: core }).map((entry) => entry.name)
  return [...new Set([...core, ...matches])]
}

/** @param {unknown} text */
export function firstLine(text, maxLength = 140) {
  const line = String(text ?? '').replace(/\s+/g, ' ').trim()
  return line.length > maxLength ? line.slice(0, maxLength - 1) + '…' : line
}

/**
 * Pure view of the currently exposed tool set for tests and diagnostics.
 * @param {{name:string, description?:string}[]} allTools
 * @param {Iterable<string>} active
 */
export function activeToolEntries(allTools, active) {
  const names = new Set(active)
  return allTools.filter((tool) => names.has(tool.name)).map((tool) => ({ name: tool.name, description: firstLine(tool.description) }))
}
