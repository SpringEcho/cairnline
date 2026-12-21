// SPDX-License-Identifier: MIT
// DSH-specific wiring for progressive tool disclosure. Uses the scoped
// ctx.tools.restrict() seam per agent; re-applies by disposing the previous
// restriction (restrictions intersect, so changing the set requires a fresh one).
//
// IMPORTANT (2026-12-20 incident fix):
//  - Restrict with a DENY list of known non-core tools, never an ALLOW list.
//    An allow list built from an incomplete catalog silently removes every
//    inherited tool it did not see (live DSH hot reload: 115 -> 4 tools).
//  - The catalog is the cumulative union of the host-level view and the
//    agent-scoped view (built-in DSH tools are agent-scoped). Names are never
//    forgotten, so a restriction cannot make the catalog shrink and oscillate.
//  - tools/change refreshes the catalog: late registrations are hidden once
//    they are observed; until then the failure mode is fail-open, not lockout.

import { activeToolEntries, firstLine, searchTools } from '../context/tool-catalog.js'

export const CAIRNLINE_OWN_TOOLS = ['cairnline_tool_search', 'cairnline_tool_activate', 'cairnline_budget', 'cairnline_mission', 'cairnline_workflow', 'cairnline_memory', 'cairnline_proposals', 'cairnline_compact', 'cairnline_dashboard', 'cairnline_isolation']

function entryOf(tool) {
  if (!tool || typeof tool.name !== 'string' || !tool.name) return null
  return { name: tool.name, description: firstLine(tool.description) }
}

export class DshToolExposure {
  /**
   * @param {{ctx: any, coreTools: string[], searchLimit?: number, enabled?: boolean, extraDenyForAgent?: (agent:any)=>string[]}} options
   */
  constructor(options) {
    this.ctx = options.ctx
    this.enabled = options.enabled !== false
    this.coreTools = options.coreTools ?? []
    this.searchLimit = options.searchLimit ?? 8
    this.extraDenyForAgent = options.extraDenyForAgent ?? null
    /** @type {Map<object, {agent:any, active:Set<string>, entries:Map<string,{name:string,description:string}>, disposer:(()=>void)|null, signature:string, applying:boolean, error?:string}>} */
    this.states = new Map()
  }

  install() {
    this.ctx.on('agent/created', (payload) => { this.attach(payload.agent) })
    this.ctx.on('tools/change', () => { this.refreshAll() })
    let agents
    try { agents = typeof this.ctx.get === 'function' ? this.ctx.get('agents') : undefined } catch { agents = undefined }
    for (const agent of agents?.list?.() ?? []) this.attach(agent)
  }

  /** Host-level catalog (may omit agent-scoped built-ins on some DSH versions). */
  catalog(agent) {
    const state = agent ? this.states.get(agent) : undefined
    if (state) return [...state.entries.values()]
    const entries = this._read(() => this.ctx.tools.getAll?.())
    return entries
  }

  _read(getter) {
    const out = []
    try {
      for (const tool of getter() ?? []) {
        const entry = entryOf(tool)
        if (entry) out.push(entry)
      }
    } catch { /* a root may be temporarily unavailable during reload */ }
    return out
  }

  _refreshCatalog(agent, state) {
    let changed = false
    const views = [
      () => this.ctx.tools.getAll?.(),
      () => agent?.ctx?.tools?.getAll?.(),
    ]
    for (const getter of views) {
      for (const entry of this._read(getter)) {
        const previous = state.entries.get(entry.name)
        if (!previous || previous.description !== entry.description) {
          state.entries.set(entry.name, entry)
          changed = true
        }
      }
    }
    return changed
  }

  refreshAll() {
    if (!this.enabled) return
    for (const state of this.states.values()) {
      if (state.applying) continue
      this._refreshCatalog(state.agent, state)
      this.apply(state.agent, state)
    }
  }

  attach(agent) {
    if (!agent) return undefined
    const state = { agent, active: new Set(), entries: new Map(), disposer: null, signature: '', applying: false }
    for (const name of [...this.coreTools, ...CAIRNLINE_OWN_TOOLS]) state.active.add(name)
    this.states.set(agent, state)
    this._refreshCatalog(agent, state)
    this.apply(agent, state)
    return state
  }

  apply(agent, state) {
    if (state.applying) return
    // Own registrations and inclusions are exempt from restrictions, and the
    // three Cairnline tools are registered in the host scope, but keeping them
    // out of the deny list makes the intent explicit.
    const own = new Set(CAIRNLINE_OWN_TOOLS)
    const roleDeny = new Set(typeof this.extraDenyForAgent === 'function' ? (this.extraDenyForAgent(agent) ?? []) : [])
    // Role-based deny (ADR-0027) applies even to core/own tools; ordinary
    // progressive disclosure still exempts core + own tools.
    const deny = [...state.entries.keys()].filter(name => roleDeny.has(name) || (!state.active.has(name) && !own.has(name))).sort()
    const signature = deny.join('\n')
    if (state.disposer && signature === state.signature) return
    state.applying = true
    try {
      if (state.disposer) {
        try { state.disposer() } catch { /* already disposed with agent */ }
        state.disposer = null
      }
      state.signature = signature
      if (deny.length === 0) { state.error = undefined; return }
      try {
        state.disposer = agent.ctx.tools.restrict({ deny })
        state.error = undefined
      } catch (error) {
        state.error = error?.message ?? String(error)
      }
    } finally {
      state.applying = false
    }
  }

  stateFor(agent) {
    if (!this.enabled) {
      const entries = this.catalog(agent).map(entry => entry.name)
      return { agent, active: new Set(entries), entries: new Map(), disposer: null, signature: '' }
    }
    return this.states.get(agent) ?? this.attach(agent)
  }

  activeNames(agent) {
    return [...this.stateFor(agent).active]
  }

  search(agent, query) {
    const state = this.stateFor(agent)
    if (this.enabled) this._refreshCatalog(agent, state)
    const results = searchTools([...state.entries.values()], query, {
      limit: this.searchLimit,
      exclude: this.enabled ? [...state.active] : [],
    })
    return { results, active: [...state.active] }
  }

  activate(agent, names) {
    if (!this.enabled) {
      return { ok: false, added: [], unknown: [], active: this.catalog(agent).map(tool => tool.name) }
    }
    const state = this.stateFor(agent)
    this._refreshCatalog(agent, state)
    const known = new Set(state.entries.keys())
    const added = []
    const unknown = []
    let changed = false
    for (const name of names ?? []) {
      if (!known.has(String(name))) { unknown.push(String(name)); continue }
      if (!state.active.has(String(name))) { state.active.add(String(name)); added.push(String(name)); changed = true }
    }
    if (changed) this.apply(agent, state)
    return {
      ok: added.length > 0, added, unknown, active: [...state.active],
      activeTools: activeToolEntries([...state.entries.values()], state.active),
    }
  }
}
