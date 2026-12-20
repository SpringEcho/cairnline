// SPDX-License-Identifier: MIT
// M2 workflow-tool authorization fixtures (ADR-0026).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { apply } from '../../src/index.js'
import { authorizeWorkflowAction, workflowCallerRole } from '../../src/mission/workflow-authorization.js'

class FakeCtx {
  constructor() { this.agents = []; this.listeners = new Map(); this.effects = []; this.tools = { registered: [], register: (tool) => { this.tools.registered.push(tool); return () => {} }, getAll: () => this.tools.registered } }
  effect(fn) { const d = fn(); if (typeof d === 'function') this.effects.push(d); return d }
  dispose() { for (const d of this.effects.splice(0).reverse()) { try { d() } catch {} } }
  on(event, fn) { if (!this.listeners.has(event)) this.listeners.set(event, []); this.listeners.get(event).push(fn); return () => {} }
  get(name) { return name === 'agents' ? { list: () => this.agents } : undefined }
  tool(name) { const t = this.tools.registered.find((x) => x.name === name); if (!t) throw new Error(`tool ${name} not registered`); return t }
}
function tmp(prefix) { return fs.mkdtempSync(path.join(os.tmpdir(), `cairnline-m2-wfa-${prefix}-`)) }
function cleanup(ctx, dir) { try { ctx.dispose() } catch {} try { fs.rmSync(dir, { recursive: true, force: true }) } catch {} }
const execOf = (sessionId) => ({ agent: { session: { id: sessionId } } })
async function setup(dir, authorization) {
  const ctx = new FakeCtx()
  apply(ctx, { dataDir: dir, context: { progressiveTools: false }, policy: { ssrfResolveDns: false }, budget: { defaultLimit: { tokensIn: 100000, tokensOut: 1000, toolCalls: 100 }, defaultMaxOutputTokens: 100 }, mission: { authorization } })
  return { ctx, wf: ctx.tool('cairnline_workflow'), mt: ctx.tool('cairnline_mission') }
}

export default {
  name: 'm2-workflow-auth',
  version: '0.1.0',
  fixtures: [
    {
      id: 'wfa-role-resolution-and-custom',
      title: 'authorizeWorkflowAction resolves operator/execution/evaluation/guest, honors custom allowedRoles and disabled permissive mode',
      async run() {
        const coordinator = { roleForSession: (sid) => ({ 'exec-1': 'execution', 'eval-1': 'evaluation' })[sid] ?? null }
        const config = { mission: { authorization: { enabled: true, operatorSessions: ['op-1'], allowedRoles: {} } } }
        const roleOp = workflowCallerRole({ exec: execOf('op-1'), coordinator, authorization: config.mission.authorization })
        const roleGuest = workflowCallerRole({ exec: execOf('guest-1'), coordinator, authorization: config.mission.authorization })
        const allowCreateOp = authorizeWorkflowAction({ action: 'create', exec: execOf('op-1'), config, coordinator }).allowed === true
        const denyCreateExec = authorizeWorkflowAction({ action: 'create', exec: execOf('exec-1'), config, coordinator }).allowed === false
        const allowEval = authorizeWorkflowAction({ action: 'evaluate', exec: execOf('eval-1'), config, coordinator }).allowed === true
        const denyClaimEval = authorizeWorkflowAction({ action: 'claim', exec: execOf('eval-1'), config, coordinator }).allowed === false
        const allowStatusGuest = authorizeWorkflowAction({ action: 'status', exec: execOf('guest-1'), config, coordinator }).allowed === true
        const denyCreateGuest = authorizeWorkflowAction({ action: 'create', exec: execOf('guest-1'), config, coordinator }).allowed === false
        const custom = { mission: { authorization: { enabled: true, operatorSessions: ['op-1'], allowedRoles: { evaluate: ['operator', 'execution'] } } } }
        const customAllow = authorizeWorkflowAction({ action: 'evaluate', exec: execOf('exec-1'), config: custom, coordinator }).allowed === true
        const disabled = authorizeWorkflowAction({ action: 'cancel', exec: execOf('unknown'), config: { mission: { authorization: { enabled: false } } }, coordinator })
        const pass = roleOp === 'operator' && roleGuest === 'guest' && allowCreateOp && denyCreateExec && allowEval && denyClaimEval && allowStatusGuest && denyCreateGuest && customAllow && disabled.allowed === true && disabled.role === 'unrestricted'
        return { pass, baseline: 'any session can invoke every workflow action', cairnline: `roles=${roleOp}/${roleGuest}/exec/eval; createOp=${allowCreateOp} createExec=${!denyCreateExec}; evalAllowed=${allowEval}; claimEvalDenied=${denyClaimEval}; guestStatus=${allowStatusGuest} guestCreateDenied=${denyCreateGuest}; custom=${customAllow}; disabledPermissive=${disabled.allowed}` }
      },
    },
    {
      id: 'wfa-operator-lifecycle-and-evaluator',
      title: 'Operator controls lifecycle; execution-bound session submits but cannot evaluate/cancel/create; evaluation-bound session evaluates but cannot claim/cancel',
      async run() {
        const dir = tmp('roles'); const h = await setup(dir, { enabled: true, operatorSessions: ['op-1'], allowedRoles: {} })
        try {
          const op = execOf('op-1'), exec1 = execOf('exec-1'), eval1 = execOf('eval-1')
          const call = (args, exec) => h.wf.execute(args, exec); const revOf = (s) => Number((s.match(/revision=(\d+)/) ?? [])[1])
          let r = await call({ action: 'create', missionId: 'm1', goal: 'auth' }, op)
          r = await call({ action: 'plan', missionId: 'm1', tasks: [{ id: 'a', goal: 'work', maxAttempts: 1 }] }, op)
          r = await call({ action: 'arm', missionId: 'm1', expectedRevision: revOf(r.summary) }, op)
          r = await call({ action: 'start', missionId: 'm1', expectedRevision: revOf(r.summary) }, op)
          r = await call({ action: 'claim', missionId: 'm1', taskId: 'a', sessionId: 'exec-1' }, op)
          const m = r.summary.match(/attempt=(\S+) epoch=(\d+) session=(\S+)/); const attemptId = m[1]; const epoch = Number(m[2])
          const statusExec = /status=running/.test((await call({ action: 'status', missionId: 'm1' }, exec1)).summary)
          const codeOf = async (promise) => { try { await promise; return null } catch (e) { return e.code } }
          const execEvalCode = await codeOf(call({ action: 'evaluate', missionId: 'm1', taskId: 'a', attemptId, epoch, verdict: 'pass', evidence: [{ hash: 'h' }] }, exec1))
          const execCancelCode = await codeOf(call({ action: 'cancel', missionId: 'm1', expectedRevision: 1 }, exec1))
          const execCreateCode = await codeOf(call({ action: 'create', missionId: 'm2', goal: 'x' }, exec1))
          r = await call({ action: 'submit', missionId: 'm1', attemptId, epoch, output: { ok: true } }, exec1)
          const submitted = /submitted attempt=/.test(r.summary)
          await h.mt.execute({ action: 'bind', missionId: 'm1', sessionId: 'eval-1', role: 'evaluation' }, op)
          const evalClaimCode = await codeOf(call({ action: 'claim', missionId: 'm1', taskId: 'a', sessionId: 'eval-1' }, eval1))
          const evalCancelCode = await codeOf(call({ action: 'cancel', missionId: 'm1', expectedRevision: 1 }, eval1))
          r = await call({ action: 'evaluate', missionId: 'm1', taskId: 'a', attemptId, epoch, verdict: 'pass', evidence: [{ hash: 'sha256:auth' }] }, eval1)
          const evaluated = /verdict=pass/.test(r.summary) && /status=completed/.test((await call({ action: 'status', missionId: 'm1' }, eval1)).summary)
          const pass = statusExec && execEvalCode === 'CAIRNLINE_WORKFLOW_FORBIDDEN' && execCancelCode === 'CAIRNLINE_WORKFLOW_FORBIDDEN' && execCreateCode === 'CAIRNLINE_WORKFLOW_FORBIDDEN' && submitted && evalClaimCode === 'CAIRNLINE_WORKFLOW_FORBIDDEN' && evalCancelCode === 'CAIRNLINE_WORKFLOW_FORBIDDEN' && evaluated
          return { pass, baseline: 'agents can self-evaluate or cancel missions regardless of role', cairnline: `exec status=${statusExec}, eval/cancel/create forbidden=${execEvalCode === 'CAIRNLINE_WORKFLOW_FORBIDDEN'}/${execCancelCode === 'CAIRNLINE_WORKFLOW_FORBIDDEN'}/${execCreateCode === 'CAIRNLINE_WORKFLOW_FORBIDDEN'}, submitted=${submitted}; eval claim/cancel forbidden=${evalClaimCode === 'CAIRNLINE_WORKFLOW_FORBIDDEN'}/${evalCancelCode === 'CAIRNLINE_WORKFLOW_FORBIDDEN'}, evaluated=${evaluated}` }
        } finally { cleanup(h.ctx, dir) }
      },
    },
    {
      id: 'wfa-guest-restrictions',
      title: 'Unlisted unbound guest session can list/status only; lifecycle mutations are forbidden',
      async run() {
        const dir = tmp('guest'); const h = await setup(dir, { enabled: true, operatorSessions: ['op-1'], allowedRoles: {} })
        try {
          const op = execOf('op-1'), guest = execOf('guest-1')
          let r = await h.wf.execute({ action: 'create', missionId: 'm1', goal: 'guest test' }, op)
          let createCode = null
          try { await h.wf.execute({ action: 'create', missionId: 'm-guest', goal: 'x' }, guest) } catch (e) { createCode = e.code }
          let cancelCode = null
          try { await h.wf.execute({ action: 'cancel', missionId: 'm1', expectedRevision: 1 }, guest) } catch (e) { cancelCode = e.code }
          const list = await h.wf.execute({ action: 'list' }, guest); const status = await h.wf.execute({ action: 'status', missionId: 'm1' }, guest)
          const pass = createCode === 'CAIRNLINE_WORKFLOW_FORBIDDEN' && cancelCode === 'CAIRNLINE_WORKFLOW_FORBIDDEN' && /m1:draft/.test(list.summary) && /status=draft/.test(status.summary)
          return { pass, baseline: 'any unbound agent is treated as operator', cairnline: `create=${createCode}; cancel=${cancelCode}; list="${list.summary}"; statusOK=${/status=draft/.test(status.summary)}` }
        } finally { cleanup(h.ctx, dir) }
      },
    },
    {
      id: 'wfa-empty-operator-sessions-compat',
      title: 'With enabled authorization and empty operatorSessions, unbound sessions act as operators while bound evaluation sessions stay restricted',
      async run() {
        const dir = tmp('open-ops'); const h = await setup(dir, { enabled: true, operatorSessions: [], allowedRoles: {} })
        try {
          const op = execOf('any-unbound'), eval1 = execOf('eval-1')
          let r = await h.wf.execute({ action: 'create', missionId: 'm-open', goal: 'x' }, op)
          const created = /status=draft/.test(r.summary)
          await h.mt.execute({ action: 'bind', missionId: 'm-open', sessionId: 'eval-1', role: 'evaluation' }, op)
          let cancelCode = null
          try { await h.wf.execute({ action: 'cancel', missionId: 'm-open', expectedRevision: 1 }, eval1) } catch (e) { cancelCode = e.code }
          const statusOk = /status=draft/.test((await h.wf.execute({ action: 'status', missionId: 'm-open' }, eval1)).summary)
          const pass = created && cancelCode === 'CAIRNLINE_WORKFLOW_FORBIDDEN' && statusOk
          return { pass, baseline: 'enabled auth with no operator list locks everyone or leaves bound roles unrestricted', cairnline: `unboundOperatorCreated=${created}; boundEvalCancel=${cancelCode}; boundEvalStatus=${statusOk}` }
        } finally { cleanup(h.ctx, dir) }
      },
    },
  ],
}
