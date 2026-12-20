// SPDX-License-Identifier: MIT
// M2 automatic tool→EffectLedger interception fixtures (ADR-0021).
import { MissionRuntime } from '../../src/mission/runtime.js'
import { createToolEffectInterceptor, defaultSideEffectForTool } from '../../src/mission/tool-effect-interceptor.js'
import { DshSubagentWorkerAdapter } from '../../src/mission/dsh-subagent-adapter.js'
import { argsDigest } from '../../src/core/util.js'

function setup(sessionId = 'worker-s') {
  const rt = new MissionRuntime({ clock: () => 1_000_000 })
  rt.createMission({ id: 'm1', goal: 'tool effects' })
  rt.acceptPlan('m1', { tasks: [{ id: 'a', goal: 'work', maxAttempts: 2 }] })
  rt.armMission('m1', { expectedRevision: rt.getMission('m1').revision })
  rt.startMission('m1', { expectedRevision: rt.getMission('m1').revision })
  const attempt = rt.claimTask('a', { workerId: 'w', sessionId })
  return { rt, attempt }
}
const execOf = (name, callId, sessionId = 'worker-s', args = { path: 'a.txt' }) => ({ name, callId, arguments: args, agent: { session: { id: sessionId } } })

export default {
  name: 'm2-tool-effects',
  version: '0.1.0',
  fixtures: [
    {
      id: 'interceptor-intent-commit-replay',
      title: 'Interceptor records intent before next(), commits on success with result digest, refuses committed replay',
      async run() {
        const { rt, attempt } = setup()
        let nextCalls = 0; const seen = []
        const intercept = createToolEffectInterceptor({ runtime: rt, sideEffectForTool: (tool) => tool === 'write' ? 'idempotent' : defaultSideEffectForTool(tool) })
        const exec = execOf('write', 'call-1')
        const success = { isError: false, value: { ok: true }, content: [] }
        const result = await intercept(exec, async () => { nextCalls++; seen.push(rt.effects.list({ attemptId: attempt.id }).map((e) => e.status)); return success })
        const effects = rt.effects.list({ attemptId: attempt.id })
        let replayCode = null
        try { await intercept(exec, async () => { nextCalls++; return success }) } catch (e) { replayCode = e.code }
        const pass = result === success && nextCalls === 1 && seen[0].length === 1 && seen[0][0] === 'intent' && effects.length === 1 && effects[0].status === 'committed' && effects[0].missionId === 'm1' && effects[0].taskId === 'a' && effects[0].tool === 'write' && effects[0].sideEffect === 'idempotent' && /^sha256:[a-f0-9]{64}$/.test(effects[0].resultDigest) && replayCode === 'EFFECT_REPLAYED'
        return { pass, baseline: 'tool calls invisible to effect ledger; retries duplicate side effects', cairnline: `intentBeforeNext=${seen[0][0]}; committed=${effects[0].status}; resultDigest=${effects[0].resultDigest.slice(0, 18)}…; replay=${replayCode}; nextCalls=${nextCalls}` }
      },
    },
    {
      id: 'interceptor-failures-unknown',
      title: 'isError results and throws are recorded failed; unknown and unresolved non-idempotent intents are refused before next()',
      async run() {
        const { rt, attempt } = setup()
        const intercept = createToolEffectInterceptor({ runtime: rt, sideEffectForTool: (tool) => tool === 'write' ? 'idempotent' : defaultSideEffectForTool(tool) })
        const failureResult = { isError: true, error: { message: 'disk full' }, content: [] }
        const returned = await intercept(execOf('write', 'call-2'), async () => failureResult)
        let thrownSame = false
        try { await intercept(execOf('write', 'call-3'), async () => { throw new Error('explode') }) } catch (e) { thrownSame = /explode/.test(e.message) }
        const failedEffects = rt.effects.list({ attemptId: attempt.id, status: 'failed' })
        const failedResultRecorded = failedEffects.length === 2 && failedEffects.some((e) => /disk full/.test(e.reason)) && failedEffects.some((e) => /explode/.test(e.reason))
        const unknownExec = execOf('pwsh', 'call-4', 'worker-s', { command: 'expensive' })
        const seeded = rt.effects.beginIntent({ missionId: 'm1', taskId: 'a', attemptId: attempt.id, tool: 'pwsh', argsDigest: argsDigest(unknownExec.arguments), sideEffect: 'non-idempotent', toolCallId: 'call-4' }).effect
        rt.effects.markUnknown(seeded.id, { reason: 'crash window' })
        let nextCalls = 0; let unknownCode = null
        try { await intercept(unknownExec, async () => { nextCalls++; return { isError: false } }) } catch (e) { unknownCode = e.code }
        const unresolvedExec = execOf('pwsh', 'call-5', 'worker-s', { command: 'another' })
        rt.effects.beginIntent({ missionId: 'm1', taskId: 'a', attemptId: attempt.id, tool: 'pwsh', argsDigest: argsDigest(unresolvedExec.arguments), sideEffect: 'non-idempotent', toolCallId: 'call-5' })
        let unresolvedCode = null
        try { await intercept(unresolvedExec, async () => { nextCalls++; return { isError: false } }) } catch (e) { unresolvedCode = e.code }
        const pass = returned === failureResult && thrownSame && failedResultRecorded && unknownCode === 'EFFECT_UNKNOWN' && unresolvedCode === 'EFFECT_UNRESOLVED' && nextCalls === 0
        return { pass, baseline: 'failed calls look like success; unknown side effects retried', cairnline: `isErrorRecorded=${failedResultRecorded}; thrownSame=${thrownSame}; unknown=${unknownCode}; unresolved=${unresolvedCode}; nextCallsAfterRefusals=${nextCalls}` }
      },
    },
    {
      id: 'interceptor-nonmission-readonly-inactive',
      title: 'Interceptor skips unrelated sessions, read-only/default-none tools, and attempts that are no longer active',
      async run() {
        const { rt, attempt } = setup('worker-s')
        const intercept = createToolEffectInterceptor({ runtime: rt })
        let calls = 0; const next = async () => { calls++; return { isError: false, value: {} } }
        await intercept(execOf('write', 'c-other', 'other-session'), next)
        await intercept(execOf('read', 'c-read', 'worker-s'), next)
        const before = rt.effects.list({ missionId: 'm1' }).length
        rt.submitAttempt(attempt.id, { epoch: attempt.epoch })
        const activeAfterSubmit = rt.findActiveAttemptBySession('worker-s')
        await intercept(execOf('write', 'c-after', 'worker-s'), next)
        let bindCode = null
        try { rt.bindAttemptSession(attempt.id, 'child-x') } catch (e) { bindCode = e.code }
        const pass = calls === 3 && before === 0 && activeAfterSubmit === null && rt.effects.list({ missionId: 'm1' }).length === 0 && bindCode === 'ATTEMPT_NOT_ACTIVE' && defaultSideEffectForTool('read') === 'none' && defaultSideEffectForTool('pwsh') === 'non-idempotent'
        return { pass, baseline: 'every tool call recorded blindly or inactive attempts accepted', cairnline: `nextCalls=${calls}; effects=${rt.effects.list({ missionId: 'm1' }).length}; activeAfterSubmit=${activeAfterSubmit}; bindAfterSubmit=${bindCode}` }
      },
    },
    {
      id: 'dsh-adapter-session-bind-intercept',
      title: 'DshSubagentWorkerAdapter binds activation childId to active attempt; interceptor routes tool calls from that child session into the attempt effect ledger',
      async run() {
        const { rt, attempt } = setup('placeholder')
        const subagents = { calls: [], async startActivation(request) { this.calls.push(request); return { childId: 'child-77', name: 'agent-1', result: Promise.resolve({ stopReason: 'completed', output: [{ type: 'text', text: 'done' }], structured: { output: { ok: true }, checkpoint: { sessionSeq: 0 } } }), dispose: async () => {} } } }
        const worker = new DshSubagentWorkerAdapter({ subagents, parent: { id: 'lead' } })
        await worker.run({ missionId: 'm1', task: { id: 'a', goal: 'work' }, attempt, runtime: rt, handoff: null })
        const bound = rt.getAttempt(attempt.id)
        const active = rt.findActiveAttemptBySession('child-77')
        const intercept = createToolEffectInterceptor({ runtime: rt, sideEffectForTool: () => 'idempotent' })
        const result = await intercept(execOf('write', 'call-child', 'child-77', { path: 'result.txt' }), async () => ({ isError: false, value: { written: true }, content: [] }))
        const effects = rt.effects.list({ attemptId: attempt.id })
        rt.bindAttemptSession(attempt.id, 'child-88')
        const pass = bound.sessionId === 'child-77' && active?.id === attempt.id && result.isError === false && effects.length === 1 && effects[0].status === 'committed' && effects[0].tool === 'write' && rt.findActiveAttemptBySession('child-77') === null && rt.findActiveAttemptBySession('child-88')?.id === attempt.id
        return { pass, baseline: 'child session id unknown to mission ledger; tool calls unattributed', cairnline: `childId=${bound.sessionId}; routedEffect=${effects[0]?.status}/${effects[0]?.tool}; rebind=${rt.findActiveAttemptBySession('child-88')?.id === attempt.id}` }
      },
    },
  ],
}
