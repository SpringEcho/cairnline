// SPDX-License-Identifier: MIT
// DSH-specific wiring for progressive tool disclosure. Uses the scoped
// ctx.tools.restrict() seam per agent; re-applies by disposing the previous
// restriction (restrictions intersect, so widening requires a fresh one).

import { activeToolEntries, searchTools } from '../context/tool-catalog.js'
import { firstLine } from '../context/tool-catalog.js'

export class DshToolExposure {
  /**
   * @param {{ctx: any, coreTools: string[], searchLimit?: number}} options
   */
  constructor(options) {
    this.ctx = options.ctx
    this.enabled = options.enabled !== false
    this.coreTools = options.coreTools ?? []
    this.searchLimit = options.searchLimit ?? 8
    /** @type {Map<object, {agent:any, active:Set<string>, disposer: (()=>void)|null, error?: string}>} */
    this.states = new Map()
  }

  install() {
    this.ctx.on('agent/created', (payload) => {
      this.attach(payload.agent)
    })
    let agents
    try { agents = typeof this.ctx.get === 'function' ? this.ctx.get('agents') : undefined } catch { agents = undefined }
    for (const agent of agents?.list?.() ?? []) this.attach(agent)
  }

  /** Unscoped catalog of all registered tools, including those currently hidden. */
  catalog() {
    try {
      return this.ctx.tools.getAll().map((tool) => ({ name: tool.name, description: firstLine(tool.description) }))
    } catch {
      return []
    }
  }

  attach(agent) {
    const names = new Set(this.catalog().map((tool) => tool.name))
    const state = { agent, active: new Set(), disposer: null }
    for (const name of [...this.coreTools, 'cairnline_tool_search', 'cairnline_tool_activate', 'cairnline_budget']) {
      if (names.has(name)) state.active.add(name)
    }
    this.states.set(agent, state)
    this.apply(agent, state)
    return state
  }

  apply(agent, state) {
    if (state.disposer) {
      try { state.disposer() } catch { /* already disposed with agent */ }
      state.disposer = null
    }
    const known = new Set(this.catalog().map((tool) => tool.name))
    const allow = [...state.active].filter((name) => known.has(name))
    try {
      state.disposer = agent.ctx.tools.restrict({ allow })
      state.error = undefined
    } catch (error) {
      state.error = error?.message ?? String(error)
    }
  }

  stateFor(agent) {
    if (!this.enabled) {
      return { agent, active: new Set(this.catalog().map((tool) => tool.name)), disposer: null }
    }
    return this.states.get(agent) ?? this.attach(agent)
  }

  activeNames(agent) {
    return [...this.stateFor(agent).active]
  }

  search(agent, query) {
    const state = this.stateFor(agent)
    const results = searchTools(this.catalog(), query, {
      limit: this.searchLimit,
      exclude: this.enabled ? [...state.active] : [],
    })
    return { results, active: [...state.active] }
  }

  activate(agent, names) {
    if (!this.enabled) {
      return { ok: false, added: [], unknown: [], active: this.catalog().map((tool) => tool.name) }
    }
    const state = this.stateFor(agent)
    const known = new Set(this.catalog().map((tool) => tool.name))
    const added = []
    const unknown = []
    let changed = false
    for (const name of names ?? []) {
      if (!known.has(String(name))) { unknown.push(String(name)); continue }
      if (!state.active.has(name)) { state.active.add(name); added.push(name); changed = true }
    }
    if (changed) this.apply(agent, state)
    return {
      ok: added.length > 0, added, unknown, active: [...state.active],
      activeTools: activeToolEntries(this.catalog(), state.active),
    }
  }
}
