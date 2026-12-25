// SPDX-License-Identifier: MIT
// M2 structured Handoff (ADR-0018): derive a compact retry brief from the
// previous Attempt's output/checkpoint/handoff and its evaluation history.
// The brief is data for the next worker (and optionally a prompt section);
// it never replaces the durable events.

const EVIDENCE_FIELDS = ['hash', 'note', 'reason', 'message', 'ref', 'category', 'retryable', 'check', 'passed', 'expected', 'actual']
const compactEvidence = (items) => !Array.isArray(items) ? [] : items.slice(0, 20).map((item) => {
  if (typeof item === 'string') return item.slice(0, 500)
  if (!item || typeof item !== 'object') return String(item).slice(0, 500)
  const out = {}
  for (const key of EVIDENCE_FIELDS) if (item[key] !== undefined) out[key] = typeof item[key] === 'string' ? item[key].slice(0, 500) : item[key]
  return out
})

/** @param {{mission:any, task:any, attempt:any, evaluations?: any[]}} input */
export function buildHandoff({ mission, task, attempt, evaluations = [] } = {}) {
  if (!mission || !task || !attempt) return null
  const h = attempt.handoff && typeof attempt.handoff === 'object' ? attempt.handoff : {}
  const related = evaluations.filter((e) => e.taskId === task.id && e.attemptId === attempt.id)
  const lastEval = related.length ? related[related.length - 1] : null
  const evidenceRefs = related.flatMap((e) => Array.isArray(e.evidence) ? e.evidence.map((item) => item?.hash).filter(Boolean) : [])
  return {
    schemaVersion: 1,
    missionId: mission.id,
    taskId: task.id,
    goal: task.goal,
    fromAttemptId: attempt.id,
    fromEpoch: attempt.epoch,
    attemptStatus: attempt.status,
    exitReason: attempt.exitReason ?? null,
    output: attempt.output ?? null,
    done: Array.isArray(h.done) ? h.done : [],
    remaining: Array.isArray(h.remaining) ? h.remaining : [],
    decisions: Array.isArray(h.decisions) ? h.decisions : [],
    evidenceRefs: [...new Set(evidenceRefs)],
    // ADR-0093 verifier-driven retry: carry the evaluator's failure evidence
    // (assertion/test notes, refs, expected/actual) into the next attempt, not
    // just the free-text reason and opaque hashes.
    failure: lastEval?.verdict === 'fail' ? { attemptId: lastEval.attemptId, reason: lastEval.reason ?? '', evaluationId: lastEval.evaluationId, evaluatorId: lastEval.evaluatorId ?? null, evidence: compactEvidence(lastEval.evidence) } : null,
    nextSteps: Array.isArray(h.nextSteps) ? h.nextSteps : [],
    pitfalls: Array.isArray(h.pitfalls) ? h.pitfalls : [],
    checkpoint: attempt.checkpoint ?? null,
    createdAt: lastEval?.at ?? attempt.endedAt ?? attempt.startedAt ?? null,
  }
}

/** Render a compact, deterministic prompt section for a retry worker. */
export function formatHandoff(handoff) {
  if (!handoff) return ''
  const lines = [
    `## Handoff for task ${handoff.taskId} (from attempt ${handoff.fromAttemptId}, epoch ${handoff.fromEpoch})`,
    `Goal: ${handoff.goal}`,
    `Attempt status: ${handoff.attemptStatus}${handoff.exitReason ? ` (${handoff.exitReason})` : ''}`,
  ]
  const section = (title, values) => {
    if (!Array.isArray(values) || values.length === 0) return
    lines.push(`${title}:`)
    for (const value of values) lines.push(`- ${typeof value === 'string' ? value : JSON.stringify(value)}`)
  }
  section('Done', handoff.done)
  section('Remaining', handoff.remaining)
  section('Decisions', handoff.decisions)
  section('Next steps', handoff.nextSteps)
  section('Pitfalls', handoff.pitfalls)
  if (handoff.failure) {
    lines.push(`Previous verification failure: ${handoff.failure.reason || '(no reason recorded)'}`)
    if (Array.isArray(handoff.failure.evidence) && handoff.failure.evidence.length) {
      lines.push('Verification failure evidence:')
      for (const item of handoff.failure.evidence) lines.push(`- ${typeof item === 'string' ? item : JSON.stringify(item)}`)
    }
  }
  if (handoff.evidenceRefs.length) lines.push(`Evidence refs: ${handoff.evidenceRefs.join(', ')}`)
  if (handoff.checkpoint) lines.push(`Checkpoint: ${JSON.stringify(handoff.checkpoint)}`)
  return lines.join('\n')
}
