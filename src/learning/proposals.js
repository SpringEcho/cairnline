// SPDX-License-Identifier: MIT
// M4 failure -> proposal pipeline (ADR-0069). Failures are classified and
// turned into draft proposals (new eval case / skill draft / policy rule /
// context adjustment) with evidence + target version. Nothing auto-applies:
// proposals stay draft/pending_review until an explicit human review accepts
// or rejects them; accepted proposals are still only records. Materialization
// into draft files (ADR-0085) is a separate human-triggered step and never
// flips `applied` or touches any live policy/skill/eval suite.

import fs from 'node:fs'
import path from 'node:path'
import { newId } from '../core/util.js'

export const FAILURE_CATEGORIES = ['spec-misunderstanding', 'plan-defect', 'tool-misuse', 'context-loss', 'policy-block', 'eval-ambiguity', 'unknown']
export function classifyFailure(input = {}) {
  const reason = String(input.reason ?? input.error ?? input.message ?? '').toLowerCase()
  if (input.category && FAILURE_CATEGORIES.includes(input.category)) return input.category
  if (/spec|requirement|acceptance|expected behavior|规格|需求/.test(reason)) return 'spec-misunderstanding'
  if (/plan|dependency|dag|schedule|计划|依赖/.test(reason)) return 'plan-defect'
  if (/tool|command|cli|exit code|permission denied|spawn|工具/.test(reason)) return 'tool-misuse'
  if (/context|budget|compact|truncat|token|上下文/.test(reason)) return 'context-loss'
  if (/policy|forbidden|denied|blocked|ssrf|policy-block|策略/.test(reason)) return 'policy-block'
  if (/eval|judge|ambiguous|verdict|评分/.test(reason)) return 'eval-ambiguity'
  return 'unknown'
}
export function proposalKindFor(category) {
  switch (category) { case 'spec-misunderstanding': return 'eval-case'; case 'tool-misuse': return 'skill-draft'; case 'policy-block': return 'policy-rule'; case 'context-loss': return 'context-adjustment'; case 'plan-defect': return 'skill-draft'; case 'eval-ambiguity': return 'eval-case'; default: return 'eval-case' }
}
export class ProposalPipeline {
  constructor({ file = null, clock = Date.now } = {}) { this.file = file ? path.resolve(file) : null; this.clock = clock; this.proposals = []; this.failures = []; if (this.file && fs.existsSync(this.file)) { try { const saved = JSON.parse(fs.readFileSync(this.file, 'utf8')); if (Array.isArray(saved.proposals)) this.proposals = saved.proposals; if (Array.isArray(saved.failures)) this.failures = saved.failures } catch { throw Object.assign(new Error('proposal store is corrupt'), { code: 'PROPOSAL_STORE_CORRUPT' }) } } }
  _save() { if (!this.file) return; fs.mkdirSync(path.dirname(this.file), { recursive: true }); const tmp = `${this.file}.${process.pid}.${Date.now()}.tmp`; fs.writeFileSync(tmp, JSON.stringify({ version: 1, updatedAt: this.clock(), failures: this.failures, proposals: this.proposals }, null, 2) + '\n', 'utf8'); fs.renameSync(tmp, this.file) }
  /** Record a failure and create a pending-review draft proposal (never auto-applied). */
  recordFailure(input = {}) {
    const now = this.clock(); const category = classifyFailure(input); const kind = proposalKindFor(category); const source = input.source ?? 'eval'; const reason = String(input.reason ?? input.error ?? input.message ?? '');
    const failure = { id: newId('fail'), category, source, missionId: input.missionId ?? null, taskId: input.taskId ?? null, attemptId: input.attemptId ?? null, reason, evidence: Array.isArray(input.evidence) ? input.evidence.map((e) => ({ ...e })) : input.evidence ? [String(input.evidence)] : [], targetVersion: input.targetVersion ?? null, createdAt: now }
    const title = `${kind}: ${category} — ${reason.slice(0, 80) || failure.id}`; const proposal = { id: newId('prop'), kind, category, title, status: 'pending_review', failureIds: [failure.id], evidence: failure.evidence.map((e) => ({ ...e })), targetVersion: failure.targetVersion, draft: buildDraft(kind, category, input, reason), createdAt: now, updatedAt: now, reviewedBy: null, reviewedAt: null, reviewNote: null, applied: false }
    this.failures.push(failure); this.proposals.push(proposal); this._save(); return { failure, proposal }
  }
  list({ status = null, kind = null } = {}) { return this.proposals.filter((p) => (!status || p.status === status) && (!kind || p.kind === kind)).map((p) => ({ ...p })) }
  get(id) { const p = this.proposals.find((x) => x.id === String(id)); return p ? { ...p } : null }
  /** Human review only: accepts/rejects; accepted proposals remain records (applied=false). */
  review(id, { decision, reviewer = 'human', note = '' } = {}) { if (decision !== 'accept' && decision !== 'reject') throw Object.assign(new TypeError('decision must be accept or reject'), { code: 'PROPOSAL_INVALID_DECISION' }); const p = this.proposals.find((x) => x.id === String(id)); if (!p) return null; if (p.status !== 'pending_review') throw Object.assign(new Error(`proposal ${p.id} already ${p.status}`), { code: 'PROPOSAL_NOT_PENDING' }); p.status = decision === 'accept' ? 'accepted' : 'rejected'; p.reviewedBy = String(reviewer); p.reviewNote = String(note); p.reviewedAt = this.clock(); p.updatedAt = p.reviewedAt; this._save(); return { ...p } }
  /** ADR-0085: record where/when an accepted proposal was materialized as draft files. `applied` is intentionally never touched (stays false). */
  markMaterialized(id, materialization = {}) { const p = this.proposals.find((x) => x.id === String(id)); if (!p) return null; const at = Number.isFinite(materialization.at) ? materialization.at : this.clock(); p.materialized = { ...materialization, at }; p.updatedAt = at; this._save(); return { ...p } }
  status() { const byStatus = {}, byCategory = {}; for (const p of this.proposals) { byStatus[p.status] = (byStatus[p.status] ?? 0) + 1; byCategory[p.category] = (byCategory[p.category] ?? 0) + 1 } return { failures: this.failures.length, proposals: this.proposals.length, byStatus, byCategory, autoApplied: 0 } }
}
function buildDraft(kind, category, input, reason) {
  if (kind === 'eval-case') return { notes: 'review before adding to evals/suites', case: { goal: input.taskGoal ?? `Recover from ${category}: ${reason.slice(0, 120)}`, input: input.taskInput ?? null, expected: input.expected ?? 'evaluator pass with evidence', rubric: input.rubric ?? [`must address: ${reason.slice(0, 160)}`] } }
  if (kind === 'skill-draft') return { notes: 'draft only; human review + version pin required', steps: input.steps ?? [`identify ${category}`, `avoid repeating: ${reason.slice(0, 120)}`, 'verify with evaluator evidence'] }
  if (kind === 'policy-rule') return { notes: 'policy change requires review/approval; never auto-enable', rule: { effect: 'ask', match: input.match ?? { tool: '*' }, reason: `failure evidence: ${reason.slice(0, 120)}` } }
  return { notes: 'context allocation change; requires human review', adjustment: { target: input.target ?? 'memory_ratio', suggestion: input.suggestion ?? 'increase memory/context budget or checkpoint frequency' } }
}
