// SPDX-License-Identifier: MIT
// M2 structured compaction digest fixtures (ADR-0029).
import { buildStructuredCompaction, buildMissionCompaction } from '../../src/mission/structured-compactor.js'
import { MissionRuntime } from '../../src/mission/runtime.js'

export default {
  name: 'm2-structured-compaction',
  version: '0.1.0',
  fixtures: [
    {
      id: 'structured-compaction-sections-evidence',
      title: 'Digest renders structured sections, machine facts, unique evidence refs and verbatim tail deterministically',
      async run() {
        const input = {
          mission: { id: 'm1', goal: 'Ship feature', status: 'running', revision: 3, planVersion: 1, blockedReason: null },
          tasks: [{ id: 'a', goal: 'design', status: 'done', attemptCount: 1 }, { id: 'b', goal: 'implement', status: 'running', attemptCount: 2 }],
          attempts: [{ id: 'at1', taskId: 'a', epoch: 1, status: 'settled', workerId: 'w1' }, { id: 'at2', taskId: 'b', epoch: 2, status: 'active', workerId: 'w2' }],
          evaluations: [{ taskId: 'a', attemptId: 'at1', verdict: 'pass', reason: 'tests green', evidence: [{ hash: 'sha256:aaa' }, { hash: 'sha256:bbb' }, { hash: 'sha256:aaa' }] }],
          evidenceRefs: ['sha256:ccc', 'sha256:aaa'], constraints: ['no network'], decisions: ['use deterministic adapter'],
          filesAndCommands: ['src/a.js modified', 'npm test -> 12 passed'], nextSteps: ['finish task b'], pitfalls: ['Windows path quoting'],
          workspace: '2 files changed, 10 insertions(+)', tests: '12 passed, 0 failed', budget: 'remaining tokensIn 500',
          tailMessages: [{ role: 'user', content: 'recent question' }, { role: 'assistant', content: 'recent answer' }], keepTail: 2, maxTokens: 5000,
        }
        const result = buildStructuredCompaction(input); const again = buildStructuredCompaction(input)
        const headings = ['[Structured compaction]', 'Goal: Ship feature', 'Mission state: m1 status=running', 'Constraints:', 'Completed:', 'Pending:', 'Decisions and reasons:', 'Files and command status:', 'Machine-derived facts:', 'Evidence references:', 'Next steps:', 'Pitfalls:', 'Recent tail (verbatim):']
        const allHeadings = headings.every((h) => result.summary.includes(h))
        const facts = result.summary.includes('tasks: a:done@1, b:running@2') && result.summary.includes('at1:a:e1:settled:w1') && result.summary.includes('workspace: 2 files changed') && result.summary.includes('tests: 12 passed') && result.summary.includes('budget: remaining tokensIn 500')
        const refsOk = JSON.stringify([...result.evidenceRefs].sort()) === JSON.stringify(['sha256:aaa', 'sha256:bbb', 'sha256:ccc']) && result.evidenceCount === 3
        const tailOk = result.summary.includes('Recent tail (verbatim):\nuser: recent question\nassistant: recent answer') && result.retainedTail.length === 2
        const pass = allHeadings && facts && refsOk && tailOk && result.summary === again.summary && result.overBudget === false && result.includedSections.includes('evidenceRefs') && result.omittedSections.length === 0
        return { pass, baseline: 'raw transcript only; no structured handoff/machine facts/evidence index', cairnline: `headings=${allHeadings}; facts=${facts}; refs=${result.evidenceRefs.join(',')}; deterministic=${result.summary === again.summary}; tokens=${result.tokensAfter}` }
      },
    },
    {
      id: 'structured-compaction-token-budget',
      title: 'maxTokens omits optional narrative sections while mandatory facts, evidence refs and verbatim tail survive',
      async run() {
        const result = buildStructuredCompaction({
          mission: { id: 'm2', goal: 'Compact', status: 'running' }, tasks: [], attempts: [], evaluations: [{ verdict: 'pass', evidence: [{ hash: 'sha256:' + 'a'.repeat(64) }] }],
          filesAndCommands: Array.from({ length: 200 }, (_, i) => `command-${i}: ${'x'.repeat(20)}`), nextSteps: ['step '.repeat(50)], constraints: ['keep evidence'], tailMessages: [{ role: 'user', content: 'short tail' }], keepTail: 1, maxTokens: 140,
        })
        const pass = result.overBudget === false && result.tokensAfter <= 140 && result.savedTokens > 0 && result.omittedSections.includes('files') && result.includedSections.includes('evidenceRefs') && result.includedSections.includes('tail') && result.includedSections.includes('machineFacts') && result.summary.includes('Recent tail (verbatim):\nuser: short tail') && result.summary.includes('sha256:' + 'a'.repeat(64)) && !result.summary.includes('command-199')
        return { pass, baseline: 'summary grows unbounded or drops evidence/tail when over budget', cairnline: `tokensAfter=${result.tokensAfter}/${result.maxTokens}; saved=${result.savedTokens}; included=${result.includedSections.join(',')}; omitted=${result.omittedSections.join(',')}; tailKept=${result.summary.includes('short tail')}` }
      },
    },
    {
      id: 'structured-compaction-keep-tail',
      title: 'keepTail retains only newest whole messages verbatim; keepTail=0 omits tail section',
      async run() {
        const messages = ['one', 'two', 'three', 'four'].map((text, i) => ({ role: i % 2 ? 'assistant' : 'user', content: text }))
        const two = buildStructuredCompaction({ mission: { id: 'm', status: 'running' }, tailMessages: messages, keepTail: 2, maxTokens: 1000 })
        const none = buildStructuredCompaction({ mission: { id: 'm', status: 'running' }, tailMessages: messages, keepTail: 0, maxTokens: 1000 })
        const twoOk = JSON.stringify(two.retainedTail) === JSON.stringify(['user: three', 'assistant: four']) && !two.summary.includes('user: one') && !two.summary.includes('assistant: two')
        const noneOk = none.retainedTail.length === 0 && none.omittedSections.includes('tail') && !none.summary.includes('Recent tail')
        const pass = twoOk && noneOk
        return { pass, baseline: 'whole history is summarized or tail is truncated arbitrarily', cairnline: `keep2="${two.retainedTail.join(' | ')}"; keep0Tail=${none.retainedTail.length}` }
      },
    },
    {
      id: 'structured-compaction-runtime-state',
      title: 'buildMissionCompaction gathers runtime tasks/attempts/evaluations/evidence without mutating mission revision',
      async run() {
        const rt = new MissionRuntime({ clock: () => 1_000_000 })
        rt.createMission({ id: 'm1', goal: 'runtime digest' }); rt.acceptPlan('m1', { tasks: [{ id: 'a', goal: 'work', maxAttempts: 1 }] })
        rt.armMission('m1', { expectedRevision: rt.getMission('m1').revision }); rt.startMission('m1', { expectedRevision: rt.getMission('m1').revision })
        const attempt = rt.claimTask('a', { workerId: 'w', sessionId: 's' }); rt.submitAttempt(attempt.id, { epoch: attempt.epoch, output: { ok: true } })
        rt.recordEvaluation('a', { attemptId: attempt.id, epoch: attempt.epoch, verdict: 'pass', evidence: [{ hash: 'sha256:feed' }] })
        const revisionBefore = rt.getMission('m1').revision
        const digest = buildMissionCompaction(rt, 'm1', { maxTokens: 4000, keepTail: 1, tailMessages: [{ role: 'user', content: 'latest note' }] })
        const pass = rt.getMission('m1').revision === revisionBefore && digest.summary.includes('Mission state: m1 status=completed') && digest.summary.includes('Completed:\n- a: work') && digest.summary.includes('a:done@1') && digest.summary.includes('pass') && JSON.stringify(digest.evidenceRefs) === JSON.stringify(['sha256:feed']) && JSON.stringify(digest.retainedTail) === JSON.stringify(['user: latest note']) && buildMissionCompaction(rt, 'missing') === null
        return { pass, baseline: 'compaction has no view of durable mission state or evidence refs', cairnline: `completed=${digest.summary.includes('status=completed')}; evidence=${digest.evidenceRefs.join(',')}; tail="${digest.retainedTail.join('')}"; revisionStable=${rt.getMission('m1').revision === revisionBefore}` }
      },
    },
  ],
}
