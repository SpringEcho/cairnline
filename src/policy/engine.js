// SPDX-License-Identifier: MIT
// Declarative policy engine: built-in SSRF rule + user rules (allow/ask/deny),
// grant matching for remembered approvals, and an optional audit sink.

import { argsDigest, getPath } from '../core/util.js'
import { checkUrl } from './ssrf.js'
import { SHELL_TOOL_NAMES, checkShellCommand, shellCommandFromArgs } from './shell-ssrf.js'
import { findSensitiveFileAccess } from './sensitive-files.js'

/**
 * @param {any} rule
 * @param {string} tool
 * @param {unknown} args
 * @returns {boolean}
 */
export function ruleMatches(rule, tool, args) {
  if (!rule) return false
  if (rule.tool !== undefined && rule.tool !== '*') {
    if (Array.isArray(rule.tool)) { if (!rule.tool.includes(tool)) return false }
    else if (rule.tool !== tool) return false
  }
  const match = rule.match
  if (!match) return true
  if (match.equals) {
    for (const [path, expected] of Object.entries(match.equals)) {
      if (getPath(args, path) !== expected) return false
    }
  }
  if (match.oneOf) {
    for (const [path, allowed] of Object.entries(match.oneOf)) {
      if (!Array.isArray(allowed) || !allowed.includes(getPath(args, path))) return false
    }
  }
  if (match.contains) {
    for (const [path, needle] of Object.entries(match.contains)) {
      const value = getPath(args, path)
      if (typeof value !== 'string' || !value.includes(String(needle))) return false
    }
  }
  if (match.regex) {
    for (const [path, pattern] of Object.entries(match.regex)) {
      const value = getPath(args, path)
      if (typeof value !== 'string') return false
      let re
      try { re = new RegExp(String(pattern)) } catch { return false }
      if (!re.test(value)) return false
    }
  }
  return true
}

export class PolicyEngine {
  /**
   * @param {object} [options]
   * @param {any[]} [options.rules] custom rules; evaluated in order after the built-in SSRF guard
   * @param {import('./grants.js').GrantStore|null} [options.grants]
   * @param {{enabled?: boolean, lookup?: Function, resolveDns?: boolean, failClosed?: boolean}} [options.ssrf]
   * @param {import('../core/jsonl-log.js').JsonlLog|null} [options.auditLog]
   */
  constructor(options = {}) {
    this.rules = Array.isArray(options.rules) ? options.rules : []
    this.grants = options.grants ?? null
    this.ssrf = { enabled: true, resolveDns: false, failClosed: false, ...(options.ssrf ?? {}) }
    this.sensitiveFiles = { enabled: true, mode: 'ask', allow: [], extraPaths: [], ...(options.sensitiveFiles ?? {}) }
    this.auditLog = options.auditLog ?? null
  }

  _audit(record) {
    if (this.auditLog) this.auditLog.append('policy.decision', record)
  }

  /**
   * @param {{tool:string, args:unknown, sessionId?:string|null, agentId?:string|null, callId?:string}} request
   */
  async evaluate(request) {
    const { tool, args } = request
    const sessionId = request.sessionId ?? null
    const digest = argsDigest(args)
    const base = { tool, argsDigest: digest, sessionId, callId: request.callId }

    // Built-in SSRF guard for the fetch tool family.
    if (this.ssrf.enabled && (tool === 'web_fetch' || tool === 'fetch_url') && typeof args?.url === 'string') {
      const result = await checkUrl(args.url, {
        lookup: this.ssrf.lookup,
        resolveDns: this.ssrf.resolveDns !== false && typeof this.ssrf.lookup === 'function',
        failClosed: this.ssrf.failClosed === true,
      })
      if (result.verdict === 'deny') {
        const decision = { decision: 'deny', ruleId: 'builtin:ssrf', reason: `Cairnline SSRF guard blocked ${tool}: ${result.reason}`, category: result.category, ...base }
        this._audit({ at: Date.now(), ...decision })
        return decision
      }
    }

    // ADR-0091: the fetch-tool guard is bypassable through shell tools; apply
    // the same SSRF classifier to network targets found in shell commands.
    if (this.ssrf.enabled && this.ssrf.shellGuard !== false && SHELL_TOOL_NAMES.has(tool)) {
      const command = shellCommandFromArgs(args)
      if (command) {
        const result = await checkShellCommand(command, {
          lookup: this.ssrf.lookup,
          resolveDns: this.ssrf.resolveDns !== false && typeof this.ssrf.lookup === 'function',
          failClosed: this.ssrf.failClosed === true,
        })
        if (result.verdict === 'deny') {
          const decision = { decision: 'deny', ruleId: 'builtin:ssrf-shell', reason: `Cairnline SSRF guard blocked ${tool} network access: ${result.reason}`, category: result.category, ...base }
          this._audit({ at: Date.now(), ...decision })
          return decision
        }
      }
    }

    // ADR-0092: credential-like files require explicit approval (default 'ask')
    // before file tools or shell commands touch them.
    if (this.sensitiveFiles.enabled) {
      const hits = findSensitiveFileAccess(tool, args, { allow: this.sensitiveFiles.allow, extraPaths: this.sensitiveFiles.extraPaths })
      if (hits.length) {
        const first = hits[0]; const mode = this.sensitiveFiles.mode === 'deny' ? 'deny' : 'ask'
        const decision = { decision: mode, ruleId: 'builtin:sensitive-file', reason: `Cairnline sensitive-file guard: ${tool} touches protected credential file ${first.path} (${first.category}); explicit approval required`, category: first.category, ...base }
        this._audit({ at: Date.now(), ...decision })
        return decision
      }
    }

    for (const rule of this.rules) {
      if (!ruleMatches(rule, tool, args)) continue
      const decision = rule.decision ?? 'ask'
      const ruleId = rule.id ?? 'rule'
      if (decision === 'allow') {
        return { decision: 'allow', ruleId, reason: rule.reason ?? 'allowed by policy', ...base }
      }
      if (decision === 'deny') {
        const result = { decision: 'deny', ruleId, reason: rule.reason ?? `denied by policy ${ruleId}`, ...base }
        this._audit({ at: Date.now(), ...result })
        return result
      }
      // ask: a matching active grant turns it into allow.
      const grant = this.grants?.findMatch({ tool, digest, sessionId })
      if (grant) {
        this.grants.consume(grant.id)
        const result = { decision: 'allow', ruleId, grantId: grant.id, reason: `allowed by remembered approval ${grant.id}`, ...base }
        this._audit({ at: Date.now(), ...result })
        return result
      }
      const result = { decision: 'ask', ruleId, reason: rule.reason ?? `approval required by policy ${ruleId}`, ...base }
      this._audit({ at: Date.now(), ...result })
      return result
    }

    return { decision: 'allow', ruleId: null, reason: 'no rule matched', ...base }
  }
}
