// SPDX-License-Identifier: MIT
// Shell-network SSRF guard (ADR-0091): the fetch-tool SSRF check alone is
// bypassable by asking a shell tool (pwsh / bash / ...) to reach the same
// loopback, private, link-local or metadata targets. This module extracts
// URL-like targets from a shell command and reuses the SSRF classifier before
// the command is allowed to execute.

import { checkUrl } from './ssrf.js'

export const SHELL_TOOL_NAMES = new Set([
  'pwsh', 'powershell', 'bash', 'sh', 'zsh', 'fish', 'cmd', 'cmd.exe',
  'shell', 'terminal', 'run_command', 'exec_command', 'execute_command',
])

// Client keywords that indicate the command is trying to talk to the network.
const NETWORK_CLIENT_RE = /(?:\bcurl(?:\.exe)?\b|\bwget(?:\.exe)?\b|\bInvoke-WebRequest\b|\bInvoke-RestMethod\b|\biwr\b|\birm\b|\bStart-BitsTransfer\b|\bWebClient\b|\bHttpClient\b|\bWebRequest\b|\bTcpClient\b|\bUdpClient\b|\bTest-NetConnection\b|\bTest-Connection\b|\bResolve-DnsName\b|\bnslookup\b|\bdig\b|\bnc\b|\bncat\b|\bnetcat\b|\bsocat\b|\btelnet\b|\bssh\b|\bscp\b|\bsftp\b|\bftp\b|\bping\b|\bpython[0-9.]*\b[^\n]*\b(?:urllib|requests|http\.client|httpx|socket)\b|\bnode\b[^\n]*\bfetch\b|\b(?:https?|net|tls)\.request\b|\bfetch\s*\(|\b(?:redis-cli|psql|mysql|mariadb|mongosh|mongo|sqlcmd|clickhouse-client|etcdctl|kubectl|helm|docker|podman|nerdctl|crictl|ctr|grpcurl)\b|\bopenssl\s+s_client\b|\bgit\b[^\n]*\b(?:clone|fetch|pull|push|ls-remote|submodule)\b)/i

// Literal loopback/private/link-local/metadata hosts that should never be a
// network-client target. Hostnames are matched case-insensitively.
const PRIVATE_HOST_RE = /(?:\blocalhost\b|\b127(?:\.\d{1,3}){3}\b|\b0\.0\.0\.0\b|\b169\.254\.169\.254\b|\b10(?:\.\d{1,3}){3}\b|\b192\.168(?:\.\d{1,3}){2}\b|\b172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2}\b|\[::1?\]|\b::1\b|\bmetadata\.google\.internal\b|\bmetadata\.goog\b|\bmetadata\.azure\.internal\b|\b100\.100\.100\.200\b|\bkubernetes\.default(?:\.svc)?\b)/i

const URL_RE = /\b(?:https?|wss?|ftp|gopher|dict):\/\/[^\s'"`<>|;)\]}]+/gi
const PROTOCOL_RELATIVE_RE = /(?:^|[\s'"`(=])(\/\/(?:\[[0-9a-f:.]+\]|[A-Za-z0-9.-]+)(?::\d+)?(?:\/[^\s'"`<>|;)]*)?)/gi
const PRIVATE_HOST_PORT_RE = /\b(?:localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|169\.254\.169\.254|\[::1\]|10(?:\.\d{1,3}){3}|192\.168(?:\.\d{1,3}){2}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2}):\d+\b/gi
// Scheme-less targets understood by curl/wget (decimal/hex/octal/short IPv4,
// bracketed IPv6); only consulted when a network client keyword is present.
const OBFUSCATED_HOST_RE = /(?:^|[\s'"`(=,;|&<>/@:])((?:(?:0x[0-9a-f]{1,8}|\d{1,4})(?:\.(?:0x[0-9a-f]{1,8}|\d{1,4})){1,3}|\d{8,10}|0x[0-9a-f]{6,8}|(?:0x[0-9a-f]{1,8}|\d{1,10}):\d{1,5}(?![0-9a-fx])|\[[0-9a-f:.]+(?:%25[0-9a-z]+|%[0-9a-z]+)?\]|(?:fe80:[0-9a-f:]+|f[cd][0-9a-f]{2}:[0-9a-f:]+|::ffff:[0-9a-f:.]+|::1))(?::\d{1,5})?(?:\/[^\s'"`<>|;)]*)?)/gi
// Decoding an encoded payload in the same shell command as a network client
// can hide a loopback/metadata URL from static URL extraction (e.g.
// `echo <base64> | base64 -d | curl -K -`). Deny the combination defensively.
const ENCODED_PAYLOAD_RE = /(?:\bbase64\s+(?:-d|--decode|-D)\b|\bFromBase64String\b|\bcertutil(?:\.exe)?\s+-decode\b|\bxxd\s+-r\b|\bopenssl\s+(?:enc\s+)?base64\s+-d\b|\bbytes\.fromhex\s*\(|\bBuffer\.from\s*\([^)]*,\s*['"]base64['"]\s*\))/i
// PowerShell -EncodedCommand hides the whole script (including any URL) from
// static analysis; decoding a payload directly into a shell/interpreter is the
// same delegation pattern. Both are denied defensively for agent shell tools.
const ENCODED_POWERSHELL_RE = /\b(?:powershell|pwsh)(?:\.exe)?\b[^\n]*(?:-EncodedCommand\b|-enc(?:odedcommand)?\b)/i
const SHELL_INTERPRETER_RE = /\b(?:bash|sh|zsh|fish|powershell|pwsh|cmd(?:\.exe)?|python[0-9.]*|node|iex|Invoke-Expression)\b/i

/**
 * Extract candidate network targets from a shell command string.
 * @param {unknown} command
 * @returns {string[]}
 */
export function extractShellNetworkTargets(command) {
  const text = String(command ?? '')
  const urls = []
  for (const m of text.matchAll(URL_RE)) urls.push(m[0].replace(/[.,;]+$/, ''))
  for (const m of text.matchAll(PROTOCOL_RELATIVE_RE)) urls.push('http:' + m[1])
  const extra = []
  for (const m of text.matchAll(PRIVATE_HOST_PORT_RE)) {
    const authority = m[0]
    if (urls.some((u) => u.toLowerCase().includes(authority.toLowerCase()))) continue
    extra.push(`http://${authority}/`)
  }
  if (NETWORK_CLIENT_RE.test(text)) {
    for (const m of text.matchAll(OBFUSCATED_HOST_RE)) {
      // HH:MM-like short numeric values are usually option values/times, not
      // host:port targets; keep the 4+ digit short host:port forms (0:8080,
      // 127:8080, 0x7f:8080) covered.
      if (/^\d{1,3}:\d{1,2}$/.test(m[1])) continue
      const candidate = `http://${m[1]}/`.replace(/\/\/\/+$/, '/')
      if (!urls.some((u) => u.toLowerCase().includes(m[1].toLowerCase()))) extra.push(candidate)
    }
  }
  return [...new Set([...urls, ...extra])]
}

/**
 * Decide whether a shell command should be blocked by the SSRF guard.
 * @param {unknown} command
 * @param {{lookup?: Function, resolveDns?: boolean, failClosed?: boolean}} [options]
 * @returns {Promise<{verdict:'allow'|'deny', category?:string, reason?:string, target?:string, kind?:string}>}
 */
export async function checkShellCommand(command, options = {}) {
  const text = String(command ?? '')
  if (!text.trim()) return { verdict: 'allow' }
  const resolveDns = options.resolveDns !== false && typeof options.lookup === 'function'
  for (const raw of extractShellNetworkTargets(text)) {
    const result = await checkUrl(raw, { lookup: options.lookup, resolveDns, failClosed: options.failClosed === true })
    if (result.verdict === 'deny') {
      return { verdict: 'deny', category: result.category, reason: result.reason, target: result.url ?? raw, kind: 'url' }
    }
  }
  if (ENCODED_PAYLOAD_RE.test(text) && NETWORK_CLIENT_RE.test(text)) {
    return { verdict: 'deny', category: 'encoded-network-target', reason: 'shell command decodes an encoded payload and invokes a network client', target: null, kind: 'heuristic' }
  }
  if (ENCODED_POWERSHELL_RE.test(text)) {
    return { verdict: 'deny', category: 'encoded-shell-command', reason: 'shell command uses an encoded PowerShell command that hides its target', target: null, kind: 'heuristic' }
  }
  if (ENCODED_PAYLOAD_RE.test(text) && SHELL_INTERPRETER_RE.test(text)) {
    return { verdict: 'deny', category: 'encoded-shell-execution', reason: 'shell command decodes a payload and executes it with a shell/interpreter', target: null, kind: 'heuristic' }
  }
  if (NETWORK_CLIENT_RE.test(text) && PRIVATE_HOST_RE.test(text)) {
    return { verdict: 'deny', category: 'shell-private-host', reason: 'shell command invokes a network client against a loopback/private/metadata host', target: null, kind: 'heuristic' }
  }
  return { verdict: 'allow' }
}

/**
 * Read the command string out of a shell tool's arguments.
 * @param {unknown} args
 * @returns {string}
 */
export function shellCommandFromArgs(args) {
  if (!args || typeof args !== 'object') return ''
  const a = /** @type {any} */ (args)
  for (const key of ['command', 'cmd', 'script', 'code', 'input']) {
    if (typeof a[key] === 'string' && a[key].trim()) return a[key]
  }
  if (Array.isArray(a.command) && a.command.every((x) => typeof x === 'string')) return a.command.join(' ')
  return ''
}
