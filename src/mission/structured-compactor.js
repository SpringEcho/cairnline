// SPDX-License-Identifier: MIT
// M2 structured compaction digest (ADR-0029). Deterministic, budgeted summary
// of mission state: model-authored-style handoff sections + machine-derived
// facts + evidence references + verbatim recent tail. It does not call an LLM
// and does not mutate the session; it is the summary payload a CompactionEngine
// backend would write as its checkpoint message.

import { cjkAwareCount } from '../context/tokenizer.js'

const str = (value) => (value === null || value === undefined ? '' : typeof value === 'string' ? value : JSON.stringify(value))
const list = (value) => (Array.isArray(value) ? value.filter((item) => item !== null && item !== undefined && item !== '') : [])
const unique = (items) => [...new Set(items)]

function renderMessages(messages) {
  return messages.map((message) => {
    if (typeof message === 'string') return message
    const role = str(message?.role ?? 'message')
    const content = message?.content
    const text = typeof content === 'string' ? content : Array.isArray(content)
      ? content.map((block) => typeof block === 'string' ? block : str(block?.text ?? block)).join('')
      : str(content ?? message)
    return `${role}: ${text}`
  })
}

function evidenceRefsFromState(evaluations, artifacts) {
  const refs = []
  for (const evaluation of evaluations) {
    for (const item of list(evaluation?.evidence)) {
      if (typeof item === 'string') refs.push(item)
      else if (item && typeof item === 'object') {
        if (typeof item.hash === 'string') refs.push(item.hash)
        else if (typeof item.ref === 'string') refs.push(item.ref)
      }
    }
  }
  for (const ref of list(artifacts)) refs.push(typeof ref === 'string' ? ref : ref?.ref)
  return unique(refs.filter(Boolean))
}

/**
 * Build a deterministic structured compaction digest.
 * All optional sections are rendered in a stable order; older/lower-priority
 * sections are omitted whole when they would exceed maxTokens. The recent tail
 * is always preserved verbatim (newest whole messages first, up to keepTail).
 *
 * @param {{
 *   mission?: any, tasks?: any[], attempts?: any[], evaluations?: any[],
 *   tailMessages?: any[], keepTail?: number, maxTokens?: number,
 *   constraints?: any[], decisions?: any[], filesAndCommands?: any[], nextSteps?: any[], pitfalls?: any[],
 *   workspace?: any, tests?: any, budget?: any, evidenceRefs?: string[]
 * }} [input]
 */
export function buildStructuredCompaction(input = {}) {
  const maxTokens = Number.isFinite(input.maxTokens) && input.maxTokens > 0 ? Math.floor(input.maxTokens) : 2000
  const keepTail = Number.isFinite(input.keepTail) && input.keepTail >= 0 ? Math.floor(input.keepTail) : 4
  const mission = input.mission ?? {}
  const tasks = list(input.tasks); const attempts = list(input.attempts); const evaluations = list(input.evaluations)
  const messages = list(input.tailMessages)
  const tail = renderMessages(keepTail === 0 ? [] : messages.slice(-keepTail))
  const explicitRefs = list(input.evidenceRefs).map(str)
  const evidenceRefs = unique([...evidenceRefsFromState(evaluations, input.artifacts), ...explicitRefs])

  const completed = tasks.filter((task) => task?.status === 'done').map((task) => `${task.id}: ${str(task.goal ?? task.title ?? '')}`.trim())
  const pending = tasks.filter((task) => task?.status !== 'done' && task?.status !== 'cancelled').map((task) => `${task.id}: ${task.status ?? 'unknown'} (attempts ${task.attemptCount ?? 0})${task.goal ? ` — ${str(task.goal)}` : ''}`)
  const taskBoard = tasks.map((task) => `${task.id}:${task.status ?? 'unknown'}@${task.attemptCount ?? 0}`).join(', ') || '(none)'
  const attemptLines = attempts.map((attempt) => `${attempt.id}:${attempt.taskId ?? '?'}:e${attempt.epoch ?? '?'}:${attempt.status ?? 'unknown'}${attempt.workerId ? `:${attempt.workerId}` : ''}`).join(', ') || '(none)'
  const evaluationLines = evaluations.map((evaluation) => `${evaluation.taskId ?? '?'}:${evaluation.attemptId ?? '?'}:${evaluation.verdict ?? 'unknown'}${evaluation.reason ? ` (${str(evaluation.reason)})` : ''}`).join(', ') || '(none)'
  const machineFacts = [
    `tasks: ${taskBoard}`,
    `attempts: ${attemptLines}`,
    `evaluations: ${evaluationLines}`,
    `evidenceRefs: ${evidenceRefs.length}`,
  ]
  if (input.workspace !== null && input.workspace !== undefined) machineFacts.push(`workspace: ${str(input.workspace)}`)
  if (input.tests !== null && input.tests !== undefined) machineFacts.push(`tests: ${str(input.tests)}`)
  if (input.budget !== null && input.budget !== undefined) machineFacts.push(`budget: ${str(input.budget)}`)

  const section = (title, lines) => {
    const clean = list(lines).map(str).filter(Boolean)
    return clean.length ? `${title}:\n${clean.map((line) => `- ${line}`).join('\n')}` : ''
  }
  const orderedSections = [
    { key: 'goal', text: mission.goal ? `Goal: ${str(mission.goal)}` : '' },
    { key: 'mission', text: `Mission state: ${mission.id ?? '(unknown)'} status=${mission.status ?? 'unknown'}${mission.blockedReason ? ` blockedReason=${mission.blockedReason}` : ''} revision=${mission.revision ?? 0} planVersion=${mission.planVersion ?? 0}` },
    { key: 'constraints', text: section('Constraints', input.constraints) },
    { key: 'completed', text: section('Completed', completed) },
    { key: 'pending', text: section('Pending', pending) },
    { key: 'decisions', text: section('Decisions and reasons', input.decisions) },
    { key: 'files', text: section('Files and command status', input.filesAndCommands) },
    { key: 'machineFacts', text: section('Machine-derived facts', machineFacts) },
    { key: 'evidenceRefs', text: section('Evidence references', evidenceRefs) },
    { key: 'nextSteps', text: section('Next steps', input.nextSteps) },
    { key: 'pitfalls', text: section('Pitfalls', input.pitfalls) },
    { key: 'tail', text: tail.length ? `Recent tail (verbatim):\n${tail.join('\n')}` : '' },
  ]
  const header = '[Structured compaction]'
  // Always keep: header, mission state, goal, machine facts, evidence refs and
  // the verbatim tail. Optional narrative sections are added whole when they fit.
  const mandatoryKeys = new Set(['goal', 'mission', 'machineFacts', 'evidenceRefs', 'tail'])
  const texts = Object.fromEntries(orderedSections.map((s) => [s.key, s.text]))
  const included = []
  const omitted = []
  const join = (keys) => [header, ...keys.map((key) => texts[key]).filter(Boolean)].join('\n\n')
  let chosen = orderedSections.map((s) => s.key).filter((key) => mandatoryKeys.has(key) && texts[key])
  for (const s of orderedSections) {
    if (mandatoryKeys.has(s.key) || !s.text) continue
    const candidate = join([...chosen, s.key])
    if (cjkAwareCount(candidate) <= maxTokens) chosen.push(s.key)
    else omitted.push(s.key)
  }
  // Preserve the logical section order in the final summary.
  const order = orderedSections.map((s) => s.key)
  const orderedChosen = order.filter((key) => chosen.includes(key))
  let summary = join(orderedChosen)
  // Mandatory content alone can exceed a very small budget (the verbatim tail
  // is never truncated); report actual token count honestly.
  for (const key of orderedChosen) included.push(key)
  if (tail.length === 0) omitted.push('tail')
  for (const s of orderedSections) if (s.text && !chosen.includes(s.key) && !omitted.includes(s.key)) omitted.push(s.key)
  const beforeText = [mission.goal, ...messages.map((m) => str(m?.content ?? m)), ...list(input.filesAndCommands)].filter(Boolean).join('\n')
  const tokensBefore = cjkAwareCount(beforeText)
  const tokensAfter = cjkAwareCount(summary)
  return {
    summary, sections: orderedChosen, includedSections: included, omittedSections: unique(omitted),
    evidenceRefs, retainedTail: tail.slice(), evidenceCount: evidenceRefs.length,
    tokensBefore, tokensAfter, savedTokens: Math.max(0, tokensBefore - tokensAfter), maxTokens, keepTail,
    overBudget: tokensAfter > maxTokens,
    stablePrefix: [header, texts.goal, texts.mission].filter(Boolean).join('\n\n'),
    volatileSuffix: texts.tail || '',
  }
}

/**
 * Gather a runtime mission state and build its structured compaction digest.
 * @param {any} runtime MissionRuntime instance
 * @param {string} missionId
 * @param {Parameters<typeof buildStructuredCompaction>[0]} [options]
 */
export function buildMissionCompaction(runtime, missionId, options = {}) {
  const state = runtime.getState(missionId)
  if (!state) return null
  return buildStructuredCompaction({
    ...options,
    mission: state.mission,
    tasks: state.tasks ?? [],
    attempts: state.attempts ?? [],
    evaluations: state.evaluations ?? [],
  })
}
