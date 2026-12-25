// SPDX-License-Identifier: MIT
// ADR-0085: accepted proposal -> staged materialization artifacts.
// Human-triggered only. Never auto-applies: proposal.applied stays false and
// nothing under live policy/skill/eval-suite paths is read or written.
// Files are created once (exclusive create) under <outDir>/<dir>/<id>.<ext>;
// an identical existing file is accepted as already present and never
// rewritten, a differing existing file is reported as a conflict and left
// untouched.

import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

export const MATERIALIZE_KINDS = Object.freeze({
  'eval-case': Object.freeze({ dir: 'evals', ext: '.json' }),
  'skill-draft': Object.freeze({ dir: 'skills', ext: '.md' }),
  'policy-rule': Object.freeze({ dir: 'policy', ext: '.md' }),
  'context-adjustment': Object.freeze({ dir: 'context', ext: '.md' }),
})

const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
const sha256 = (text) => crypto.createHash('sha256').update(text, 'utf8').digest('hex')
const iso = (value) => (Number.isFinite(value) ? new Date(value).toISOString() : null)
const oneLine = (value) => String(value ?? '').replace(/[\r\n]+/g, ' ').trim()
const mdCell = (value) => oneLine(value ?? '').replaceAll('|', '\\|')
const pretty = (value) => JSON.stringify(value ?? null, null, 2)
function fence(text, lang = '') {
  const longest = Math.max(0, ...[...String(text).matchAll(/`+/g)].map((m) => m[0].length))
  const marker = '`'.repeat(Math.max(3, longest + 1))
  return `${marker}${lang}\n${text}\n${marker}`
}

const HEADINGS = { 'skill-draft': 'Skill draft', 'policy-rule': 'Policy rule draft', 'context-adjustment': 'Context adjustment draft' }
const NOT_ACTIVE = {
  'skill-draft': 'an active skill',
  'policy-rule': 'an active policy rule',
  'context-adjustment': 'an applied context setting',
}

/**
 * Render the deterministic file content for one accepted proposal.
 * Provenance always carries evidence, targetVersion, reviewer, decision,
 * generatedAt and `applied` (copied from the proposal, which stays false).
 */
export function renderMaterializedArtifact(proposal, at) {
  const p = proposal ?? {}
  const spec = MATERIALIZE_KINDS[p.kind]
  if (!spec) throw Object.assign(new TypeError(`unsupported proposal kind: ${p.kind}`), { code: 'MATERIALIZE_UNSUPPORTED_KIND' })
  const provenance = {
    schema: 'cairnline.proposal-materialization/v1',
    id: String(p.id ?? ''),
    kind: p.kind,
    category: p.category ?? null,
    title: p.title ?? '',
    status: p.status ?? null,
    targetVersion: p.targetVersion ?? null,
    evidence: Array.isArray(p.evidence) ? p.evidence : [],
    reviewer: p.reviewedBy ?? null,
    reviewedAt: p.reviewedAt ?? null,
    reviewNote: p.reviewNote ?? '',
    decision: 'accepted',
    generatedAt: at,
    applied: p.applied === true,
  }
  if (spec.ext === '.json') return JSON.stringify({ ...provenance, draft: p.draft ?? null }, null, 2) + '\n'
  const lines = [
    `# ${HEADINGS[p.kind] ?? 'Proposal draft'}: ${oneLine(p.title) || provenance.id}`,
    '',
    `> Draft materialized from an accepted proposal. Human review required — this file is not ${NOT_ACTIVE[p.kind] ?? 'an applied change'} and nothing here is auto-applied.`,
    '',
    '## Provenance',
    '',
    '| Field | Value |',
    '| --- | --- |',
    `| Proposal | ${mdCell(provenance.id)} |`,
    `| Kind | ${mdCell(provenance.kind)} |`,
    `| Category | ${mdCell(provenance.category ?? '—')} |`,
    `| Target version | ${mdCell(provenance.targetVersion ?? '—')} |`,
    `| Reviewer | ${mdCell(provenance.reviewer ?? '—')} |`,
    `| Decision | ${provenance.decision} |`,
    `| Reviewed at | ${mdCell(iso(provenance.reviewedAt) ?? '—')} |`,
    `| Generated at | ${mdCell(iso(at) ?? '—')} |`,
    `| Applied | ${provenance.applied} |`,
    '',
    '## Review note',
    '',
    provenance.reviewNote ? fence(oneLine(provenance.reviewNote)) : '_(none)_',
    '',
    '## Draft',
    '',
    fence(pretty(p.draft), 'json'),
    '',
    '## Evidence',
    '',
    provenance.evidence.length ? fence(pretty(provenance.evidence), 'json') : '_(no evidence recorded)_',
    '',
  ]
  return lines.join('\n')
}

/**
 * Materialize accepted, not-yet-materialized proposals into draft files.
 *
 * @param {object|object[]} proposals ProposalPipeline instance (records are
 *   updated + persisted through markMaterialized) or a plain array of records
 *   (mutated in place with a `materialized` field).
 * @param {{outDir: string, now?: number|(() => number)}} options
 * @returns {{outDir:string, generatedAt:number, items:object[], counts:object, skipped:{pending:number, rejected:number, other:number}}}
 */
export function materializeAccepted(proposals, { outDir, now = Date.now } = {}) {
  if (typeof outDir !== 'string' || !outDir.trim()) throw Object.assign(new TypeError('materializeAccepted requires outDir'), { code: 'MATERIALIZE_INVALID_OUTDIR' })
  const root = path.resolve(outDir)
  const at = typeof now === 'function' ? now() : Number.isFinite(now) ? now : Date.now()
  const records = Array.isArray(proposals) ? proposals : Array.isArray(proposals?.proposals) ? proposals.proposals : null
  if (!records) throw new TypeError('materializeAccepted requires a ProposalPipeline or an array of proposals')
  const pipeline = !Array.isArray(proposals) && typeof proposals.markMaterialized === 'function' ? proposals : null
  const skipped = { pending: 0, rejected: 0, other: 0 }
  const items = []
  for (const p of records) {
    if (!p || typeof p !== 'object') { skipped.other++; continue }
    if (p.status !== 'accepted') { if (p.status === 'pending_review') skipped.pending++; else if (p.status === 'rejected') skipped.rejected++; else skipped.other++; continue }
    if (p.materialized && typeof p.materialized === 'object' && p.materialized.at != null) {
      items.push({ id: String(p.id ?? ''), kind: p.kind ?? null, path: p.materialized.path ?? null, outDir: p.materialized.outDir ?? null, sha256: p.materialized.sha256 ?? null, action: 'already-materialized' })
      continue
    }
    const spec = MATERIALIZE_KINDS[p.kind]
    const id = String(p.id ?? '')
    if (!spec) { items.push({ id, kind: p.kind ?? null, path: null, action: 'unsupported-kind' }); continue }
    if (!SAFE_ID.test(id) || id.includes('..')) { items.push({ id, kind: p.kind, path: null, action: 'unsafe-id' }); continue }
    const relative = `${spec.dir}/${id}${spec.ext}`
    const absolute = path.join(root, spec.dir, `${id}${spec.ext}`)
    if (!absolute.startsWith(root + path.sep)) { items.push({ id, kind: p.kind, path: null, action: 'unsafe-id' }); continue }
    const content = renderMaterializedArtifact(p, at)
    const digest = sha256(content)
    fs.mkdirSync(path.dirname(absolute), { recursive: true })
    let action = 'materialized'
    try {
      fs.writeFileSync(absolute, content, { encoding: 'utf8', flag: 'wx' })
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error
      const existing = fs.readFileSync(absolute, 'utf8')
      if (existing !== content) {
        items.push({ id, kind: p.kind, path: relative, outDir: root, action: 'conflict', existingSha256: sha256(existing), expectedSha256: digest })
        continue
      }
      action = 'present'
    }
    const meta = { at, path: relative, outDir: root, sha256: digest }
    if (pipeline) pipeline.markMaterialized(id, meta)
    else { p.materialized = meta; p.updatedAt = at }
    items.push({ id, kind: p.kind, path: relative, outDir: root, sha256: digest, action })
  }
  const counts = { materialized: 0, alreadyMaterialized: 0, present: 0, conflict: 0, unsupportedKind: 0, unsafeId: 0 }
  const countKey = { materialized: 'materialized', 'already-materialized': 'alreadyMaterialized', present: 'present', conflict: 'conflict', 'unsupported-kind': 'unsupportedKind', 'unsafe-id': 'unsafeId' }
  for (const item of items) counts[countKey[item.action]]++
  return { outDir: root, generatedAt: at, items, counts, skipped }
}
