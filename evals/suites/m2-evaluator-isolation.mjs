// SPDX-License-Identifier: MIT
// M2 evaluator read-only tool isolation fixtures (ADR-0027).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { apply } from '../../src/index.js'
import { deniedToolsForAgent, DEFAULT_EVALUATOR_DENIED_TOOLS } from '../../src/mission/workflow-authorization.js'

class FakeCtx {
  constructor(agents = []) { this.agents = agents; this.listeners = new Map(); this.effects = []; this.tools = { registered: [], register: (tool) => { this.tools.registered.push(tool); return () => {} }, getAll: () => this.tools.registered } }
  effect(fn) { const d = fn(); if (typeof d === 'function') this.effects.push(d); return d }
  dispose() { for (const d of this.effects.splice(0).reverse()) { try { d() } catch {} } }
  on(event, fn) { if (!this.listeners.has(event)) this.listeners.set(event, []); this.listeners.get(event).push(fn); return () => {} }
  get(name) { return name === 'agents' ? { list: () => this.agents } : undefined }
  tool(name) { const t = this.tools.registered.find((x) => x.name === name); if (!t) throw new Error(`tool ${name} not registered`); return t }
}
function makeAgent(id) { const filters = []; const agent = { session: { id }, ctx: { tools: { restrict: (filter) => { const e = { filter }; filters.push(e); return () => { const i = filters.indexOf(e); if (i >= 0) filters.splice(i, 1) } } } } }; return { agent, filters } }
function tmp(prefix) { return fs.mkdtempSync(path.join(os.tmpdir(), `cairnline-m2-eval-iso-${prefix}-`)) }
function cleanup(ctx, dir) { try { ctx.dispose() } catch {} try { fs.rmSync(dir, { recursive: true, force: true }) } catch {} }

export default {
  name: 'm2-evaluator-isolation',
  version: '0.1.0',
  fixtures: [
    {
      id: 'eval-iso-policy-defaults',
      title: 'deniedToolsForAgent returns default/custom deny list only for evaluation-bound sessions under enabled authorization',
      async run() {
        const coordinator = { roleForSession: (sid) => ({ 'exec-1': 'execution', 'eval-1': 'evaluation' })[sid] ?? null }
        const base = { mission: { authorization: { enabled: true, operatorSessions: ['op-1'], allowedRoles: {}, evaluationDeniedTools: [...DEFAULT_EVALUATOR_DENIED_TOOLS] } } }
        const evalDenied = deniedToolsForAgent({ agent: { session: { id: 'eval-1' } }, config: base, coordinator })
        const execDenied = deniedToolsForAgent({ agent: { session: { id: 'exec-1' } }, config: base, coordinator })
        const opDenied = deniedToolsForAgent({ agent: { session: { id: 'op-1' } }, config: base, coordinator })
        const guestDenied = deniedToolsForAgent({ agent: { session: { id: 'guest-1' } }, config: base, coordinator })
        const custom = { mission: { authorization: { enabled: true, evaluationDeniedTools: ['write'] } } }
        const customDenied = deniedToolsForAgent({ agent: { session: { id: 'eval-1' } }, config: custom, coordinator })
        const emptyDenied = deniedToolsForAgent({ agent: { session: { id: 'eval-1' } }, config: { mission: { authorization: { enabled: true, evaluationDeniedTools: [] } } }, coordinator })
        const disabledDenied = deniedToolsForAgent({ agent: { session: { id: 'eval-1' } }, config: { mission: { authorization: { enabled: false, evaluationDeniedTools: ['write'] } } }, coordinator })
        const noKeyDefault = deniedToolsForAgent({ agent: { session: { id: 'eval-1' } }, config: { mission: { authorization: { enabled: true } } }, coordinator })
        const sameDefault = JSON.stringify(evalDenied) === JSON.stringify([...DEFAULT_EVALUATOR_DENIED_TOOLS]) && JSON.stringify(noKeyDefault) === JSON.stringify([...DEFAULT_EVALUATOR_DENIED_TOOLS])
        const pass = sameDefault && execDenied.length === 0 && opDenied.length === 0 && guestDenied.length === 0 && JSON.stringify(customDenied) === '["write"]' && emptyDenied.length === 0 && disabledDenied.length === 0 && evalDenied.includes('write') && evalDenied.includes('pwsh') && evalDenied.includes('cairnline_mission') && !evalDenied.includes('read')
        return { pass, baseline: 'evaluation sessions can write/execute arbitrary tools', cairnline: `evalDenied=${evalDenied.join(',')}; exec/op/guest denied counts=${execDenied.length}/${opDenied.length}/${guestDenied.length}; custom=${customDenied.join(',')}; empty=${emptyDenied.length}; disabled=${disabledDenied.length}` }
      },
    },
    {
      id: 'eval-iso-bind-refresh',
      title: 'Binding a session as evaluation triggers exposure.refreshAll and immediately denies write/pwsh/cairnline_mission while read remains',
      async run() {
        const dir = tmp('bind')
        const op = makeAgent('op-1'); const evalA = makeAgent('eval-1'); const ctx = new FakeCtx([op.agent, evalA.agent])
        try {
          ctx.tools.register({ name: 'read', description: 'Read a file' }); ctx.tools.register({ name: 'write', description: 'Write a file' }); ctx.tools.register({ name: 'pwsh', description: 'Run PowerShell' })
          apply(ctx, { dataDir: dir, policy: { ssrfResolveDns: false }, context: { progressiveTools: true, coreTools: ['read', 'write', 'pwsh'] }, mission: { authorization: { enabled: true, operatorSessions: ['op-1'], allowedRoles: {} } } })
          const initial = op.filters.length === 0 && evalA.filters.length === 0
          const wf = ctx.tool('cairnline_workflow'); const mt = ctx.tool('cairnline_mission')
          await wf.execute({ action: 'create', missionId: 'm1', goal: 'iso' }, { agent: op.agent })
          await mt.execute({ action: 'bind', missionId: 'm1', sessionId: 'eval-1', role: 'evaluation' }, { agent: op.agent })
          const deny = evalA.filters[0]?.filter.deny ?? []
          const pass = initial && evalA.filters.length === 1 && deny.includes('write') && deny.includes('pwsh') && deny.includes('cairnline_mission') && !deny.includes('read') && !deny.includes('cairnline_workflow')
          return { pass, baseline: 'evaluation binding does not change visible tools', cairnline: `initialClean=${initial}; evalFilters=${evalA.filters.length}; deny=${deny.join(',')}; readAllowed=${!deny.includes('read')}` }
        } finally { cleanup(ctx, dir) }
      },
    },
    {
      id: 'eval-iso-execution-operator-unaffected',
      title: 'Binding evaluation then execution: operator and execution sessions keep full tools; evaluation restriction stays stable',
      async run() {
        const dir = tmp('roles')
        const op = makeAgent('op-1'); const evalA = makeAgent('eval-1'); const execA = makeAgent('exec-1'); const ctx = new FakeCtx([op.agent, evalA.agent, execA.agent])
        try {
          ctx.tools.register({ name: 'read', description: 'Read a file' }); ctx.tools.register({ name: 'write', description: 'Write a file' }); ctx.tools.register({ name: 'pwsh', description: 'Run PowerShell' })
          apply(ctx, { dataDir: dir, policy: { ssrfResolveDns: false }, context: { progressiveTools: true, coreTools: ['read', 'write', 'pwsh'] }, mission: { authorization: { enabled: true, operatorSessions: ['op-1'], allowedRoles: {} } } })
          const wf = ctx.tool('cairnline_workflow'); const mt = ctx.tool('cairnline_mission')
          await wf.execute({ action: 'create', missionId: 'm1', goal: 'iso' }, { agent: op.agent })
          await mt.execute({ action: 'bind', missionId: 'm1', sessionId: 'eval-1', role: 'evaluation' }, { agent: op.agent })
          const denyBefore = JSON.stringify(evalA.filters[0]?.filter.deny ?? [])
          await mt.execute({ action: 'bind', missionId: 'm1', sessionId: 'exec-1', role: 'execution' }, { agent: op.agent })
          const denyAfter = JSON.stringify(evalA.filters[0]?.filter.deny ?? [])
          const pass = op.filters.length === 0 && execA.filters.length === 0 && evalA.filters.length === 1 && denyBefore === denyAfter
          return { pass, baseline: 'role bindings leak restrictions to operator/execution or change evaluation deny set', cairnline: `opFilters=${op.filters.length}; execFilters=${execA.filters.length}; evalFilters=${evalA.filters.length}; stable=${denyBefore === denyAfter}` }
        } finally { cleanup(ctx, dir) }
      },
    },
    {
      id: 'eval-iso-disabled-permissive',
      title: 'With mission.authorization disabled, evaluation-bound session has no role deny restriction',
      async run() {
        const dir = tmp('disabled')
        const evalA = makeAgent('eval-1'); const ctx = new FakeCtx([evalA.agent])
        try {
          ctx.tools.register({ name: 'read', description: 'Read a file' }); ctx.tools.register({ name: 'write', description: 'Write a file' }); ctx.tools.register({ name: 'pwsh', description: 'Run PowerShell' })
          apply(ctx, { dataDir: dir, policy: { ssrfResolveDns: false }, context: { progressiveTools: true, coreTools: ['read', 'write', 'pwsh'] }, mission: { authorization: { enabled: false } } })
          await ctx.tool('cairnline_mission').execute({ action: 'bind', missionId: 'm1', sessionId: 'eval-1', role: 'evaluation' }, { agent: { session: { id: 'op' } } })
          const pass = evalA.filters.length === 0
          return { pass, baseline: 'disabled authorization still denies tools', cairnline: `evalFilters=${evalA.filters.length}` }
        } finally { cleanup(ctx, dir) }
      },
    },
  ],
}
