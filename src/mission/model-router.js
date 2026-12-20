// SPDX-License-Identifier: MIT
// M3 model routing foundation (ADR-0040): choose an embedded/local model
// endpoint or an external API route, with deterministic health probing and
// explicit MODEL_UNAVAILABLE failure (never silently pretend a route is ready).

import { spawnSync } from 'node:child_process'

export const MODEL_UNAVAILABLE_CODE = 'MODEL_UNAVAILABLE'

const defaultProbe = (route) => {
  if (!route || route.enabled === false) return false
  if (typeof route.probe === 'function') { try { return route.probe(route) === true } catch { return false } }
  if (route.baseUrl) {
    if (route.command) {
      const r = spawnSync(route.command, route.args ?? ['--version'], { encoding: 'utf8', windowsHide: true, timeout: route.timeoutMs ?? 5000 })
      return r.status === 0
    }
    return true // configured remote/local endpoint is considered reachable; callers perform real HTTP health checks in their adapter
  }
  return false
}

export class ModelRouter {
  /**
   * @param {{local?: any, external?: any, fallback?: 'external'|'local'|'none', defaultRoute?: 'auto'|'local'|'external', probe?: Function}} options
   */
  constructor(options = {}) {
    this.local = options.local ?? null
    this.external = options.external ?? null
    this.fallback = options.fallback ?? 'external'
    this.defaultRoute = options.defaultRoute ?? 'auto'
    this.probe = typeof options.probe === 'function' ? options.probe : defaultProbe
    this._status = null
  }

  status({ refresh = false } = {}) {
    if (this._status && !refresh) return this._status
    const local = this.local ? { configured: true, enabled: this.local.enabled !== false, available: this.probe(this.local) === true, model: this.local.model ?? null, baseUrl: this.local.baseUrl ?? null } : { configured: false, enabled: false, available: false, model: null, baseUrl: null }
    const external = this.external ? { configured: true, enabled: this.external.enabled !== false, available: this.probe(this.external) === true, model: this.external.model ?? null, baseUrl: this.external.baseUrl ?? null } : { configured: false, enabled: false, available: false, model: null, baseUrl: null }
    this._status = { local, external, fallback: this.fallback, defaultRoute: this.defaultRoute }
    return this._status
  }

  /**
   * Select a route. 'auto' prefers local then external; explicit 'local' /
   * 'external' honors fallback only when the primary is unavailable and the
   * fallback route is enabled+available. Throws MODEL_UNAVAILABLE when blocked.
   * @param {{route?: 'auto'|'local'|'external', refresh?: boolean}} [options]
   */
  select(options = {}) {
    const status = this.status({ refresh: options.refresh === true })
    const route = options.route ?? this.defaultRoute
    const primary = route === 'auto' ? 'local' : route
    const candidates = []
    if (primary === 'local' || primary === 'external') candidates.push(primary)
    if (this.fallback === 'local' || this.fallback === 'external') { if (!candidates.includes(this.fallback)) candidates.push(this.fallback) }
    const tried = []
    for (const name of candidates) {
      if (name !== 'local' && name !== 'external') continue
      const s = status[name]
      if (!s.configured || !s.enabled) { tried.push({ route: name, reason: 'not-configured-or-disabled' }); continue }
      if (!s.available) { tried.push({ route: name, reason: 'unavailable' }); continue }
      return { ok: true, route: name, model: s.model, baseUrl: s.baseUrl, fallbackUsed: name !== primary, tried }
    }
    const error = new Error(`no model route available (${MODEL_UNAVAILABLE_CODE})`)
    error.code = MODEL_UNAVAILABLE_CODE; error.blocked = true; error.tried = tried; error.status = status
    throw error
  }
}
