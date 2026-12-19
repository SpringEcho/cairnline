// SPDX-License-Identifier: MIT
// Route-aware token accounting. The built-in estimator is CJK-aware and
// calibrated against DSH's fixed 4-chars-per-token heuristic; exact per-route
// tokenizers can be registered as adapters. Provider usage reported in
// assistant/message events remains the ground truth recorded by the ledger.

const CJK_RANGES = [
  [0x1100, 0x11ff], // Hangul Jamo
  [0x2e80, 0x2eff], // CJK radicals
  [0x3000, 0x303f], // CJK punctuation
  [0x3040, 0x30ff], // Hiragana / Katakana
  [0x3400, 0x4dbf], // CJK Ext A
  [0x4e00, 0x9fff], // CJK Unified
  [0xac00, 0xd7af], // Hangul syllables
  [0xf900, 0xfaff], // CJK compatibility
  [0xff00, 0xffef], // Fullwidth forms
  [0x20000, 0x2a6df], // Ext B
  [0x2a700, 0x2ebef], // Ext C-F
  [0x30000, 0x3134f], // Ext G
]

/** @param {number} cp */
export function isCjkCodePoint(cp) {
  for (const [lo, hi] of CJK_RANGES) if (cp >= lo && cp <= hi) return true
  return false
}

/**
 * Built-in estimator: ~1 token per CJK code point, ~4 characters per token for
 * everything else (whitespace included). Better than the fixed chars/4 rule
 * for Chinese/Japanese/Korean text and for mixed code+prose prompts.
 * @param {string} text
 * @returns {number}
 */
export function cjkAwareCount(text) {
  if (typeof text !== 'string' || text.length === 0) return 0
  let cjk = 0
  let other = 0
  for (const ch of text) {
    const cp = ch.codePointAt(0)
    if (isCjkCodePoint(cp)) cjk++
    else other++
  }
  return cjk + Math.ceil(other / 4)
}

/**
 * Legacy baseline estimator for comparison reports only.
 * @param {string} text
 */
export function naiveCount(text) {
  return Math.ceil(String(text ?? '').length / 4)
}

function countContent(content, ctx) {
  if (typeof content === 'string') return ctx.countText(content)
  if (!Array.isArray(content)) return content === undefined || content === null ? 0 : ctx.countText(JSON.stringify(content))
  let total = 0
  for (const block of content) {
    if (typeof block === 'string') { total += ctx.countText(block); continue }
    if (!block || typeof block !== 'object') continue
    switch (block.type) {
      case 'text':
      case 'reasoning':
      case 'thinking':
        total += ctx.countText(String(block.text ?? block.content ?? ''))
        break
      case 'image':
        total += ctx.imageTokens
        break
      case 'tool-call':
      case 'tool_call': {
        total += ctx.countText(String(block.name ?? ''))
        const args = block.arguments ?? block.input ?? block.parameters ?? {}
        total += ctx.countText(typeof args === 'string' ? args : JSON.stringify(args))
        break
      }
      case 'tool-result':
      case 'tool_result':
        total += countContent(block.content ?? block.output ?? block.result ?? '', ctx)
        break
      default:
        total += ctx.countText(JSON.stringify(block))
    }
  }
  return total
}

export class TokenEstimator {
  /**
   * @param {{adapters?: any[], imageTokens?: number}} [options]
   */
  constructor(options = {}) {
    this.adapters = []
    this.imageTokens = options.imageTokens ?? 85
    for (const adapter of options.adapters ?? []) this.registerAdapter(adapter)
  }

  /**
   * @param {{id: string, supports?: (route: string) => boolean, countText?: (text: string) => number}} adapter
   */
  registerAdapter(adapter) {
    if (!adapter || typeof adapter.id !== 'string') throw new Error('token adapter needs an id')
    if (typeof adapter.countText !== 'function') throw new Error('token adapter needs countText')
    this.adapters.push(adapter)
    return () => {
      const index = this.adapters.indexOf(adapter)
      if (index >= 0) this.adapters.splice(index, 1)
    }
  }

  /** @param {{provider?: string, model?: string}|string} route */
  resolveAdapter(route) {
    const key = typeof route === 'string' ? route : `${route?.provider ?? ''}/${route?.model ?? ''}`
    return this.adapters.find((adapter) => (adapter.supports ? adapter.supports(key) : true)) ?? null
  }

  /** @param {string} text @param {{provider?:string, model?:string}|string} [route] */
  estimateText(text, route) {
    const adapter = this.resolveAdapter(route)
    return adapter ? Math.max(0, Math.round(adapter.countText(String(text ?? ''), route))) : cjkAwareCount(String(text ?? ''))
  }

  /** @param {any} message @param {{provider?:string, model?:string}|string} [route] */
  estimateMessage(message, route) {
    const ctx = { countText: (text) => this.estimateText(text, route), imageTokens: this.imageTokens }
    const role = String(message?.role ?? 'user')
    return 4 + ctx.countText(role) + countContent(message?.content ?? message?.text ?? '', ctx)
  }

  /** @param {any[]} tools @param {{provider?:string, model?:string}|string} [route] */
  estimateTools(tools, route) {
    const ctx = { countText: (text) => this.estimateText(text, route), imageTokens: this.imageTokens }
    let total = 0
    for (const tool of tools ?? []) {
      total += 8
      total += ctx.countText(String(tool?.name ?? ''))
      total += ctx.countText(String(tool?.description ?? ''))
      const parameters = tool?.parameters ?? tool?.inputSchema ?? {}
      total += ctx.countText(JSON.stringify(parameters))
    }
    return total
  }

  /**
   * Estimate the full prompt side of one model request.
   * @param {{provider?:string, model?:string, system?:string, messages?:any[], tools?:any[]}} options
   */
  estimateRequest(options = {}) {
    const route = { provider: options.provider ?? '', model: options.model ?? '' }
    const systemTokens = options.system ? this.estimateText(options.system, route) : 0
    let messagesTokens = 0
    for (const message of options.messages ?? []) messagesTokens += this.estimateMessage(message, route)
    const toolsTokens = this.estimateTools(options.tools ?? [], route)
    return {
      route: `${route.provider}/${route.model}`,
      method: this.resolveAdapter(route) ? 'adapter' : 'cjk-aware-v1',
      systemTokens,
      messagesTokens,
      toolsTokens,
      promptTokens: systemTokens + messagesTokens + toolsTokens,
    }
  }
}

export class UsageCalibrator {
  constructor() {
    /** @type {Array<{route:string, estimated:number, actual:number, at:number}>} */
    this.records = []
  }

  /**
   * Compare a pre-call estimate with provider-reported prompt usage.
   * @param {{route:string, estimatedPrompt:number, actualPrompt:number, at?:number}} sample
   */
  record(sample) {
    this.records.push({ ...sample, at: sample.at ?? Date.now() })
  }

  /** @param {string} [route] */
  stats(route) {
    const samples = this.records.filter((r) => route === undefined || r.route === route)
    if (samples.length === 0) return { count: 0, meanAbsError: null, maxAbsError: null, meanRatio: null }
    let abs = 0
    let max = 0
    let ratio = 0
    for (const s of samples) {
      const err = Math.abs(s.estimatedPrompt - s.actualPrompt)
      abs += err
      max = Math.max(max, err)
      ratio += s.actualPrompt === 0 ? 0 : s.estimatedPrompt / s.actualPrompt
    }
    return { count: samples.length, meanAbsError: abs / samples.length, maxAbsError: max, meanRatio: ratio / samples.length }
  }
}
