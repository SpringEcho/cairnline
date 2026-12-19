// SPDX-License-Identifier: MIT
// Versioned per-route price table. Prices are USD per million tokens; cost is
// accounted in micro-USD (USD * 1e6), so tokens * pricePerMTok == costMicros.

const PRICE_FIELDS = ['inputPerMTok', 'outputPerMTok', 'cacheReadPerMTok', 'cacheWritePerMTok']

/** @param {unknown} value @returns {number|undefined} */
function nonNegative(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

export class PriceTable {
  /**
   * @param {Record<string, Record<string, number>>} [routes]
   * @param {{effectiveFrom?: string}} [meta]
   */
  constructor(routes = {}, meta = {}) {
    this.effectiveFrom = meta.effectiveFrom
    /** @type {Map<string, Record<string, number>>} */
    this.routes = new Map()
    for (const [route, prices] of Object.entries(routes ?? {})) this.set(route, prices)
  }

  static routeKey(provider, model) {
    return `${provider}/${model}`
  }

  /** @param {string} route @param {Record<string, number>} prices */
  set(route, prices) {
    const normalized = {}
    for (const field of PRICE_FIELDS) {
      const value = nonNegative(prices?.[field])
      if (value !== undefined) normalized[field] = value
    }
    this.routes.set(route, normalized)
    return this
  }

  /** @param {string} route */
  get(route) {
    return this.routes.get(route)
  }

  /**
   * Price an actual provider usage record (micro-USD) and its token buckets.
   * @param {string} route
   * @param {{inputTokens?:number,outputTokens?:number,cacheReadTokens?:number,cacheWriteTokens?:number,reasoningTokens?:number,totalTokens?:number}} usage
   */
  priceUsage(route, usage) {
    const prices = this.routes.get(route) ?? {}
    const input = Number(usage?.inputTokens ?? 0) || 0
    const output = Number(usage?.outputTokens ?? 0) || 0
    const cacheRead = Number(usage?.cacheReadTokens ?? 0) || 0
    const cacheWrite = Number(usage?.cacheWriteTokens ?? 0) || 0
    const inPrice = prices.inputPerMTok ?? 0
    const outPrice = prices.outputPerMTok ?? 0
    const cacheReadPrice = prices.cacheReadPerMTok ?? inPrice
    const cacheWritePrice = prices.cacheWritePerMTok ?? inPrice
    const costMicros = Math.round(
      input * inPrice + output * outPrice + cacheRead * cacheReadPrice + cacheWrite * cacheWritePrice
    )
    return {
      costMicros,
      priced: this.routes.has(route),
      buckets: {
        tokensIn: input + cacheRead + cacheWrite,
        tokensOut: output,
        costMicros,
        toolCalls: 0,
      },
    }
  }

  /**
   * Estimate the cost of a reservation.
   * @param {string} route
   * @param {{tokensIn?:number, tokensOut?:number}} buckets
   * @returns {number}
   */
  estimateCost(route, buckets) {
    const prices = this.routes.get(route)
    if (!prices) return 0
    const tokensIn = Number(buckets?.tokensIn ?? 0) || 0
    const tokensOut = Number(buckets?.tokensOut ?? 0) || 0
    return Math.round(tokensIn * (prices.inputPerMTok ?? 0) + tokensOut * (prices.outputPerMTok ?? 0))
  }
}
