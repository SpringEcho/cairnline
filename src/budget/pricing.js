// SPDX-License-Identifier: MIT
// Versioned per-route price table. A route may be a flat legacy schedule
// (prices per million tokens, table currency defaults to USD) or a scheduled
// entry with `peak` / `offPeak` price sets (DeepSeek official pricing).
// Prices are in currency units per million tokens; costMicros counts
// micro-currency (currency * 1e6), so tokens * pricePerMTok == costMicros.

const PRICE_FIELDS = ['inputPerMTok', 'outputPerMTok', 'cacheReadPerMTok', 'cacheWritePerMTok']

/** @param {unknown} value @returns {number|undefined} */
function nonNegative(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

function normalizePriceSet(prices) {
  const normalized = {}
  for (const field of PRICE_FIELDS) {
    const value = nonNegative(prices?.[field])
    if (value !== undefined) normalized[field] = value
  }
  return normalized
}

function normalizeRoute(prices) {
  if (!prices || typeof prices !== 'object') return null
  const currency = typeof prices.currency === 'string' && prices.currency ? prices.currency.toUpperCase() : undefined
  if (prices.peak && typeof prices.peak === 'object' || prices.offPeak && typeof prices.offPeak === 'object') {
    const peak = normalizePriceSet(prices.peak)
    const offPeak = normalizePriceSet(prices.offPeak ?? prices.peak)
    if (Object.keys(peak).length === 0 && Object.keys(offPeak).length === 0) return null
    return { scheduled: true, peak, offPeak, currency }
  }
  const flat = normalizePriceSet(prices)
  if (Object.keys(flat).length === 0) return null
  return { scheduled: false, flat, currency }
}

export class PriceTable {
  /**
   * @param {Record<string, Record<string, any>>} [routes]
   * @param {{currency?: string, effectiveFrom?: string, source?: string, timezone?: string, holidays?: string[]}} [meta]
   */
  constructor(routes = {}, meta = {}) {
    this.effectiveFrom = meta.effectiveFrom ?? null
    this.source = meta.source ?? null
    this.currency = String(meta.currency ?? 'USD').toUpperCase()
    this.timezone = meta.timezone ?? 'Asia/Shanghai'
    this.holidays = new Set(Array.isArray(meta.holidays) ? meta.holidays : [])
    /** @type {Map<string, any>} */
    this.routes = new Map()
    for (const [route, prices] of Object.entries(routes ?? {})) this.set(route, prices)
  }

  static routeKey(provider, model) {
    return `${provider}/${model}`
  }

  /** @param {string} route @param {Record<string, number>} prices */
  set(route, prices) {
    const normalized = normalizeRoute(prices)
    if (normalized) this.routes.set(route, normalized)
    return this
  }

  /** @param {string} route */
  get(route) {
    return this.routes.get(route)
  }

  /** @param {number} atMs */
  _isPeak(atMs) {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: this.timezone, weekday: 'short', hourCycle: 'h23',
      hour: '2-digit', minute: '2-digit', year: 'numeric', month: '2-digit', day: '2-digit',
    }).formatToParts(new Date(atMs))
    const get = (type) => parts.find((p) => p.type === type)?.value ?? ''
    const weekday = get('weekday')
    if (weekday === 'Sat' || weekday === 'Sun') return false
    const date = `${get('year')}-${get('month')}-${get('day')}`
    if (this.holidays.has(date)) return false
    const minutes = Number(get('hour')) * 60 + Number(get('minute'))
    return (minutes >= 9 * 60 && minutes < 12 * 60) || (minutes >= 14 * 60 && minutes < 18 * 60)
  }

  /** @param {any} entry @param {number} atMs */
  _select(entry, atMs) {
    if (!entry) return { prices: {}, schedule: null, isPeak: null }
    if (!entry.scheduled) return { prices: entry.flat, schedule: null, isPeak: null }
    const isPeak = this._isPeak(atMs)
    return { prices: isPeak ? entry.peak : entry.offPeak, schedule: isPeak ? 'peak' : 'offPeak', isPeak }
  }

  /**
   * Price an actual provider usage record (micro-currency) and its token buckets.
   * `at` selects peak/off-peak for scheduled routes; defaults to now.
   * @param {string} route
   * @param {{inputTokens?:number,outputTokens?:number,cacheReadTokens?:number,cacheWriteTokens?:number,reasoningTokens?:number,totalTokens?:number}} usage
   * @param {{at?: number}} [options]
   */
  priceUsage(route, usage, options = {}) {
    const entry = this.routes.get(route)
    const at = Number.isFinite(options.at) ? options.at : Date.now()
    const selected = this._select(entry, at)
    const prices = selected.prices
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
      currency: entry?.currency ?? this.currency,
      priced: this.routes.has(route),
      schedule: selected.schedule,
      isPeak: selected.isPeak,
      at,
      buckets: {
        tokensIn: input + cacheRead + cacheWrite,
        tokensOut: output,
        costMicros,
        toolCalls: 0,
      },
    }
  }

  /**
   * Estimate the cost of a reservation (uncached input price, output price).
   * @param {string} route
   * @param {{tokensIn?:number, tokensOut?:number}} buckets
   * @param {{at?: number}} [options]
   * @returns {number}
   */
  estimateCost(route, buckets, options = {}) {
    const entry = this.routes.get(route)
    if (!entry) return 0
    const at = Number.isFinite(options.at) ? options.at : Date.now()
    const { prices } = this._select(entry, at)
    const tokensIn = Number(buckets?.tokensIn ?? 0) || 0
    const tokensOut = Number(buckets?.tokensOut ?? 0) || 0
    return Math.round(tokensIn * (prices.inputPerMTok ?? 0) + tokensOut * (prices.outputPerMTok ?? 0))
  }
}
