// SPDX-License-Identifier: MIT
// SSRF guard: classify URLs before a fetch-like tool reaches the network.
// Static analysis covers literal IPs (including numeric/octal/hex forms
// normalized by WHATWG URL), IPv6 transition forms, localhost and metadata
// hostnames. Optional DNS resolution checks every returned address.

const LOCAL_HOSTNAMES = new Set([
  'localhost', 'metadata', 'metadata.google.internal', 'metadata.goog', 'metadata.azure.internal',
  'instance-data', 'instance-data.ec2.internal', 'kubernetes.default', 'kubernetes.default.svc',
])

const METADATA_IPS = new Set(['169.254.169.254', '169.254.170.2', '100.100.100.200', '168.63.129.16', '192.0.0.192', 'fd00:ec2::254'])

/** @param {string} text */
export function parseIPv4(text) {
  const parts = String(text).split('.')
  if (parts.length !== 4) return null
  const octets = []
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null
    const value = Number(part)
    if (value < 0 || value > 255) return null
    octets.push(value)
  }
  return octets
}

/** @param {number[]} o */
function classifyIPv4Octets(o) {
  const [a, b, c] = o
  const ip = o.join('.')
  if (METADATA_IPS.has(ip)) return { blocked: true, category: 'metadata' }
  if (a === 0) return { blocked: true, category: 'unspecified' }
  if (a === 10) return { blocked: true, category: 'private' }
  if (a === 100 && b >= 64 && b <= 127) return { blocked: true, category: 'shared' }
  if (a === 127) return { blocked: true, category: 'loopback' }
  if (a === 169 && b === 254) return { blocked: true, category: 'link-local' }
  if (a === 172 && b >= 16 && b <= 31) return { blocked: true, category: 'private' }
  if (a === 192 && b === 168) return { blocked: true, category: 'private' }
  if (a === 192 && b === 0 && c === 0) return { blocked: true, category: 'reserved' }
  if (a === 192 && b === 0 && c === 2) return { blocked: true, category: 'documentation' }
  if (a === 198 && (b === 18 || b === 19)) return { blocked: true, category: 'benchmark' }
  if (a === 198 && b === 51 && c === 100) return { blocked: true, category: 'documentation' }
  if (a === 203 && b === 0 && c === 113) return { blocked: true, category: 'documentation' }
  if (a >= 224 && a <= 239) return { blocked: true, category: 'multicast' }
  if (a >= 240) return { blocked: true, category: 'reserved' }
  return { blocked: false, category: 'public' }
}

/** @param {string} text */
export function classifyIPv4(text) {
  const octets = parseIPv4(text)
  if (!octets) return null
  return { ip: octets.join('.'), family: 4, ...classifyIPv4Octets(octets) }
}

/**
 * Expand an IPv6 literal to eight 16-bit groups. Supports '::' and embedded IPv4.
 * @param {string} input
 * @returns {number[]|null}
 */
export function expandIPv6(input) {
  let text = String(input).trim().toLowerCase().replace(/^\[|\]$/g, '')
  const zone = text.indexOf('%')
  if (zone >= 0) text = text.slice(0, zone)
  if (!text.includes(':')) return null
  let tailGroups = []
  if (text.includes('.')) {
    const lastColon = text.lastIndexOf(':')
    const ipv4 = parseIPv4(text.slice(lastColon + 1))
    if (!ipv4) return null
    tailGroups = [(ipv4[0] << 8) | ipv4[1], (ipv4[2] << 8) | ipv4[3]]
    text = text.slice(0, lastColon + 1) + (text.endsWith('::') ? '' : '')
    if (text.endsWith(':') && !text.endsWith('::')) text = text.slice(0, -1)
  }
  const halves = text.split('::')
  if (halves.length > 2) return null
  const parse = (part) => part.length === 0 ? [] : part.split(':').map((h) => {
    if (!/^[0-9a-f]{1,4}$/.test(h)) return NaN
    return parseInt(h, 16)
  })
  const left = parse(halves[0])
  const right = halves.length === 2 ? parse(halves[1]) : []
  if ([...left, ...right].some(Number.isNaN)) return null
  const known = left.length + right.length + tailGroups.length
  if (halves.length === 1 && known !== 8) return null
  if (halves.length === 2 && known > 7) return null
  const zeros = halves.length === 2 ? 8 - known : 0
  return [...left, ...Array(zeros).fill(0), ...right, ...tailGroups]
}

/** @param {string} text */
export function classifyIPv6(text) {
  const g = expandIPv6(text)
  if (!g) return null
  const ip = g.map((n) => n.toString(16)).join(':')
  if (g.every((n) => n === 0)) return { ip, family: 6, blocked: true, category: 'unspecified' }
  if (g.slice(0, 7).every((n) => n === 0) && g[7] === 1) return { ip, family: 6, blocked: true, category: 'loopback' }
  // IPv4-mapped ::ffff:a.b.c.d and IPv4-compatible ::a.b.c.d
  if (g.slice(0, 5).every((n) => n === 0) && (g[5] === 0xffff || g[5] === 0)) {
    const octets = [g[6] >> 8, g[6] & 0xff, g[7] >> 8, g[7] & 0xff]
    const inner = classifyIPv4Octets(octets)
    if (g[5] === 0xffff || inner.blocked) return { ip, family: 6, blocked: inner.blocked || g[5] === 0xffff, category: inner.blocked ? inner.category : 'ipv4-mapped' }
  }
  // NAT64 64:ff9b::/96
  if (g[0] === 0x0064 && g[1] === 0xff9b && g.slice(2, 6).every((n) => n === 0)) {
    const inner = classifyIPv4Octets([g[6] >> 8, g[6] & 0xff, g[7] >> 8, g[7] & 0xff])
    if (inner.blocked) return { ip, family: 6, blocked: true, category: `nat64-${inner.category}` }
  }
  // 6to4 2002::/16
  if (g[0] === 0x2002) {
    const inner = classifyIPv4Octets([g[1] >> 8, g[1] & 0xff, g[2] >> 8, g[2] & 0xff])
    if (inner.blocked) return { ip, family: 6, blocked: true, category: `6to4-${inner.category}` }
  }
  // Teredo 2001:0000::/32
  if (g[0] === 0x2001 && g[1] === 0x0000) return { ip, family: 6, blocked: true, category: 'teredo' }
  if ((g[0] & 0xfe00) === 0xfc00) return { ip, family: 6, blocked: true, category: 'unique-local' }
  if ((g[0] & 0xffc0) === 0xfe80) return { ip, family: 6, blocked: true, category: 'link-local' }
  if ((g[0] & 0xff00) === 0xff00) return { ip, family: 6, blocked: true, category: 'multicast' }
  if (g[0] === 0x2001 && g[1] === 0x0db8) return { ip, family: 6, blocked: true, category: 'documentation' }
  return { ip, family: 6, blocked: false, category: 'public' }
}

/**
 * Classify an IP literal of either family.
 * @param {string} text
 */
export function classifyIp(text) {
  const value = String(text ?? '').trim().replace(/^\[|\]$/g, '')
  if (value.includes(':')) return classifyIPv6(value)
  return classifyIPv4(value)
}

/**
 * Synchronous static URL check (no DNS).
 * @param {string} rawUrl
 * @param {{allowProtocols?: string[]}} [options]
 */
export function checkUrlStatic(rawUrl, options = {}) {
  const allowProtocols = options.allowProtocols ?? ['http:', 'https:']
  let url
  try { url = new URL(String(rawUrl)) } catch {
    return { verdict: 'deny', category: 'invalid-url', reason: 'URL cannot be parsed', url: String(rawUrl) }
  }
  if (!allowProtocols.includes(url.protocol)) {
    return { verdict: 'deny', category: 'protocol', reason: `protocol ${url.protocol} is not allowed`, url: url.href, protocol: url.protocol }
  }
  let hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')
  if (!hostname) return { verdict: 'deny', category: 'empty-host', reason: 'URL has no host', url: url.href }
  if (LOCAL_HOSTNAMES.has(hostname) || hostname.endsWith('.localhost')) {
    return { verdict: 'deny', category: 'local-hostname', reason: `host ${hostname} is local or metadata`, url: url.href, hostname, protocol: url.protocol }
  }
  const literal = classifyIp(hostname)
  if (literal?.blocked) {
    return { verdict: 'deny', category: literal.category, reason: `address ${literal.ip} is ${literal.category}`, url: url.href, hostname, protocol: url.protocol }
  }
  if (hostname.endsWith('.internal') || hostname.endsWith('.local')) {
    return { verdict: 'deny', category: 'internal-hostname', reason: `host ${hostname} is internal`, url: url.href, hostname, protocol: url.protocol }
  }
  return { verdict: 'allow', category: 'public-or-name', reason: 'static URL check passed', url: url.href, hostname, protocol: url.protocol }
}

/**
 * Full URL check with optional DNS resolution of every returned address.
 * @param {string} rawUrl
 * @param {{allowProtocols?: string[], lookup?: (hostname:string) => Promise<Array<{address:string, family?:number}|string>>, resolveDns?: boolean, failClosed?: boolean}} [options]
 */
export async function checkUrl(rawUrl, options = {}) {
  const base = checkUrlStatic(rawUrl, options)
  if (base.verdict !== 'allow') return base
  if (options.resolveDns === false) return base
  const lookup = options.lookup
  if (typeof lookup !== 'function') return base
  if (classifyIp(base.hostname)) return base // literal IP already checked
  let addresses
  try {
    const result = await lookup(base.hostname)
    addresses = (result ?? []).map((entry) => typeof entry === 'string' ? entry : entry.address)
  } catch (error) {
    if (options.failClosed) {
      return { ...base, verdict: 'deny', category: 'dns-error', reason: `DNS lookup failed for ${base.hostname}: ${error.message}` }
    }
    return { ...base, dnsError: error.message, resolved: [] }
  }
  for (const address of addresses) {
    const classification = classifyIp(address)
    if (classification?.blocked) {
      return { ...base, verdict: 'deny', category: `dns-${classification.category}`, reason: `${base.hostname} resolves to blocked address ${classification.ip} (${classification.category})`, resolved: addresses }
    }
  }
  return { ...base, resolved: addresses }
}
