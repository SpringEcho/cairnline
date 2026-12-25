#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// M4 stage-4 real-provider long-context / compaction task-level A/B pilot.
//
// Both sides are real DSH headless profiles with the SAME real DeepSeek provider:
//   - vanilla:  `--from-default-profile headless` only
//   - cairnline: the same profile + `plugin add <repo>` (the bundle under test, default config)
//
// The user-level task is `audit-consolidation`: 32 verbose free-text field notes
// (a corpus deliberately larger than one comfortable context, with withdrawn /
// provisional distractor figures and carry-over notes that depend on a prior
// register) must be consolidated into out/audit.json. External acceptance reads
// ONLY the files on disk; model self-reports are never trusted.
//
// Compaction: DSH's own `compaction-basic` auto-compaction (real LLM summaries,
// `compaction/*` session events) is active on BOTH variants with an identical,
// deliberately lowered threshold (COMPACTION_POLICY below): the DSH default
// (~839k tokens on a 1Mi window) cannot fire in a low-cost pilot. So this pilot
// measures long-material task performance and token cost *under the same real
// DSH auto-compaction*, NOT "Cairnline compaction vs no compaction".
//
// Real runs: isolated DSH_HOME, per-run workdir, timeout, transient-error retry,
// env-only key (never persisted or printed). Without DEEPSEEK_API_KEY the CLI
// fails closed with exit code 2 and writes NO report.
// Offline: `node scripts/m4-stage4-longcontext-ab.mjs --self-test` needs no key
// and no network; it validates corpus generation, external acceptance, pure
// scoring / usage / compaction / aggregation and fail-closed behavior.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import zlib from 'node:zlib'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { PriceTable } from '../src/budget/pricing.js'
import { officialPriceRoutes, officialPricingMeta } from '../src/config.js'
import { cjkAwareCount } from '../src/context/tokenizer.js'
import { detectLongTask } from '../src/autopilot/auto-pilot.js'

const SELF = fileURLToPath(import.meta.url)
export const REPO_ROOT = path.resolve(path.dirname(SELF), '..')
export const VARIANTS = ['vanilla', 'cairnline']
export const STAGE4_TASK_IDS = ['audit-consolidation']
export const PRICE_ROUTE = 'deepseek-official/deepseek-flash'
export const KINDS = { real: 'm4-stage4-longcontext-ab', selftest: 'm4-stage4-longcontext-ab-selftest' }
export const REAL_REPORT_BASENAME = 'm4-stage4-longcontext-ab.json'
export const SELFTEST_REPORT_BASENAME = 'm4-stage4-longcontext-ab.selftest.json'

// ---------------------------------------------------------------------------
// Task / corpus definition (self-contained, seeded, host-independent)
// ---------------------------------------------------------------------------
export const CORPUS_SEED = 20261225
export const ENTITY_COUNT = 32
export const ESCALATION_THRESHOLD = 500
export const CARRY_OVER_IDS = ['A-07', 'A-18', 'A-29']

// DSH 0.3.0-rc.2 defaults (dsh-compaction-basic): thresholdRatio 0.8,
// headroomTokens 65536, retainRatio 0.16. On the official 1,048,576-token
// window that puts automatic condensation at ~838,860 tokens.
export const DSH_DEFAULT_COMPACTION = { thresholdRatio: 0.8, headroomTokens: 65536, retainRatio: 0.16 }
// Identical, deliberately lowered policy applied to BOTH profiles. The real
// trigger is floor(min(W * thresholdRatio, W - O - headroomTokens)); with
// W = 1,048,576 and the DSH request reservation O (~256k) the ratio branch
// wins: floor(1,048,576 * 0.012) = 12,582 tokens.
export const COMPACTION_POLICY = {
  plugin: 'compaction-basic',
  provider: 'deepseek-official',
  model: 'deepseek-flash',
  contextWindow: 1048576,
  thresholdRatio: 0.012,
  headroomTokens: 0,
  retainTokens: 2500,
  maxTokens: 2000,
}
export const COMPACTION_THRESHOLD_TOKENS = Math.floor(COMPACTION_POLICY.contextWindow * COMPACTION_POLICY.thresholdRatio)
// Typical first-request prompt size observed on this DSH build (system prompt +
// tool surface + skills catalog); used only for the offline "pressure" check.
const OBSERVED_BASE_PROMPT_TOKENS = 6500

const redact = (text, key) => { let s = String(text ?? ''); if (key) s = s.split(key).join('[redacted]'); return s.replace(/sk-[A-Za-z0-9_-]+/g, '[redacted]') }

// Fail-closed credential check (env only; the key is never persisted or printed).
export function checkCredentials(env = process.env) {
  const key = env?.DEEPSEEK_API_KEY
  if (typeof key === 'string' && key.length > 0) return { ok: true, code: null, message: null }
  return { ok: false, code: 'MISSING_API_KEY', message: 'DEEPSEEK_API_KEY missing (env only); refusing to run real-provider A/B (fail-closed). Set DEEPSEEK_API_KEY or run --self-test.' }
}

function writeUtf8(dir, rel, content) { const p = path.join(dir, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, content, 'utf8'); return p }
const readText = (p) => (fs.existsSync(p) ? fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n') : null)

function mulberry32(a) {
  return function () {
    let t = (a += 0x6D2B79F5)
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
const pickIndex = (rng, n) => Math.floor(rng() * n)
const pick = (rng, arr) => arr[pickIndex(rng, arr.length)]
const sampleDistinct = (rng, arr, n) => { const copy = [...arr]; const out = []; for (let i = 0; i < Math.min(n, copy.length); i++) { const k = i + pickIndex(rng, copy.length - i); const tmp = copy[i]; copy[i] = copy[k]; copy[k] = tmp; out.push(copy[i]) } return out }
const shifted = (rng, v) => { const delta = 25 + Math.floor(rng() * 140); return Math.max(20, v + (rng() < 0.5 ? -delta : delta)) }

const SITE_NAMES = [
  'North Ridge Relay', 'Harbor Point Gauge', 'Cedar Flats Monitor', 'Mill Creek Station',
  'Sandstone Wellhead', 'Pine Hollow Sensor', 'Red Bank Outpost', 'Willow Bend Meter',
  'Granite Pass Logger', 'Ochre Valley Probe', 'Salt Marsh Station', 'Ironwood Ridge Gauge',
  'Copper Run Monitor', 'Blue Lick Wellhead', 'Larkspur Junction', 'Thistle Downs Meter',
  'Ashford Crossing', 'Kettle Rock Relay', 'Marrow Fen Probe', "Tanner's Ford Station",
  'Quarry Hill Sensor', 'Silver Creek Gauge', 'Foxglove Bend Meter', 'Harvest Moon Relay',
  'Driftwood Point Logger', 'Amber Fields Probe', 'Cold Spring Station', 'Wren Valley Gauge',
  'Basalt Bluff Monitor', 'Juniper Rise Sensor', 'Otter Creek Wellhead', 'Windrow Pass Meter',
]
const INSPECTORS = ['R. Okafor', 'M. Lindqvist', 'J. Alvarez', 'S. Bhandari', 'T. Nakamura', 'E. Mwangi', 'P. Kowalski', 'D. Ferreira', 'H. Ozawa', 'L. Brennan']
const LOGGERS = ['LR-4', 'LR-7', 'HX-2', 'TX-9', 'Vantage 3', 'Kestrel 5', 'Marlin II']
const WEATHER = ['under a steady drizzle', 'in near-freezing fog', 'with a strong crosswind', 'after two days of rain', 'in clear, cold air', 'while the access track was still muddy', 'under a low overcast sky']
const CONTEXT_LINES = [
  'The enclosure was dry and the cabling was undisturbed.',
  'A maintenance tag from the October visit was still attached to the mast.',
  'The backup battery was replaced during the same visit.',
  'Access notes were updated with the new gate code.',
  "The site's solar panel was wiped down and the mounting bolts were checked.",
  'A calibration sticker on the probe was legible and within its service window.',
  'The regional office had asked for the inspection sheet to be initialled on site.',
  'Neighbouring sites on the same loop were reporting normal telemetry.',
  'The spare fuse box was sealed and showed no sign of tampering.',
  'The enclosure heater cycled on once during the visit and then behaved normally.',
  'The mast guy wires were taut and the earth strap showed no corrosion.',
  'A spare desiccant pack was left in the cabinet and the old one was discarded.',
  'The access log at the gate showed only the scheduled maintenance visits for the month.',
  'The logger clock was checked against the site clock and was within a few seconds.',
  'Rainwater had pooled slightly in the cable trench but had not reached the connectors.',
  'The inspector noted that the padlock had been replaced since the previous quarter.',
]
const HANDOVER_LINES = [
  "The previous visit's handover sheet noted that a firmware update had been applied to the logger and that no readings were lost during the restart.",
  'According to the regional schedule, this site sits on the northern loop and is read on the same day as two neighbouring stations.',
  'The inspector arrived shortly after the morning telemetry window closed and therefore relied on the logger buffer rather than a live feed.',
  'The site folder held three earlier inspection sheets; the most recent of them was from the October round and was marked as closed.',
  'A note taped inside the cabinet door reminded visitors to record the probe serial number in the paper log before leaving the site.',
  'The local caretaker reported that the access gate had been locked all week and that no unauthorised vehicle had been seen on the track.',
]

// Only the final sentence of a normal note states the confirmed reading. Every
// other number in the note is a withdrawn / provisional / non-reading figure.
const FINAL_TEMPLATES = [
  (v) => `After the logger trace was replayed, the duty officer confirmed the final reading at **${v} units**.`,
  (v) => `The confirmed figure for the quarter is **${v} units**; every earlier figure for this site is withdrawn.`,
  (v) => `Once the replacement probe had settled, the register was closed at **${v} units**.`,
  (v) => `The duty officer's sign-off records **${v} units** as the confirmed reading for this site.`,
  (v, day) => `Final confirmed reading: **${v} units** (settled on November ${day}, 2026).`,
  (v) => `With the site inspection closed, the confirmed reading stands at **${v} units**.`,
]
const DISTRACTORS = [
  (rng, v) => `The first pass logged ${shifted(rng, v)} units, but that figure was withdrawn after the probe cable was found to be swapped.`,
  (rng, v) => `A provisional estimate of ${shifted(rng, v)} units was circulated on November ${1 + pickIndex(rng, 27)}; it was never confirmed.`,
  (rng, v) => `An earlier courier report quoted ${shifted(rng, v)} units, which was later traced to a transcription error.`,
  (rng) => `During a bench check the probe output drifted by ${3 + pickIndex(rng, 17)} units, which says nothing about the site reading.`,
  (rng) => `The logger's diagnostic counter showed ${200 + pickIndex(rng, 800)} pulses; that counter is not a reading.`,
  (rng, v) => `An unverified note in the margin mentions ${shifted(rng, v)} units from a neighbouring loop; it was not adopted for this site.`,
]
const CLOSINGS = [
  (rng) => `A follow-up visit is pencilled in for November ${1 + pickIndex(rng, 27)}.`,
  (rng) => `The inspection sheet, form ${10 + pickIndex(rng, 80)}-${String.fromCharCode(65 + pickIndex(rng, 6))}, was initialled and filed with the regional office.`,
  (rng) => `The duty officer's reference for this visit is WO-${1000 + pickIndex(rng, 8000)}.`,
  () => 'No further visits are scheduled before the end of the quarter.',
  (rng) => `The next routine check is due in ${2 + pickIndex(rng, 8)} weeks.`,
]

function buildNormalNote(rng, { id, site }) {
  const final = 110 + pickIndex(rng, 820)
  const day1 = 1 + pickIndex(rng, 27)
  const parts = []
  parts.push(`# Field note — ${id} — ${site}`)
  parts.push(`On November ${day1}, ${pick(rng, INSPECTORS)} visited ${site} ${pick(rng, WEATHER)}. The site's logger (${pick(rng, LOGGERS)}) was powered up at ${String(6 + pickIndex(rng, 4)).padStart(2, '0')}:${pick(rng, ['05', '15', '20', '35', '40', '50'])} and left to stabilise for forty minutes.`)
  parts.push(pick(rng, HANDOVER_LINES))
  parts.push(sampleDistinct(rng, CONTEXT_LINES, 6 + pickIndex(rng, 3)).join(' '))
  const a = pickIndex(rng, DISTRACTORS.length); let b = pickIndex(rng, DISTRACTORS.length); while (b === a) b = pickIndex(rng, DISTRACTORS.length); let c = pickIndex(rng, DISTRACTORS.length); while (c === a || c === b) c = pickIndex(rng, DISTRACTORS.length)
  parts.push(DISTRACTORS[a](rng, final))
  parts.push(DISTRACTORS[b](rng, final))
  parts.push(DISTRACTORS[c](rng, final))
  parts.push(FINAL_TEMPLATES[pickIndex(rng, FINAL_TEMPLATES.length)](final, 1 + pickIndex(rng, 27)))
  parts.push(CLOSINGS[pickIndex(rng, CLOSINGS.length)](rng))
  return { text: parts.join('\n\n') + '\n', final }
}

function buildCarryNote(rng, { id, site }) {
  const prior = 150 + pickIndex(rng, 780)
  const day1 = 1 + pickIndex(rng, 27)
  const parts = []
  parts.push(`# Field note — ${id} — ${site}`)
  parts.push(`On November ${day1}, ${pick(rng, INSPECTORS)} visited ${site} ${pick(rng, WEATHER)}. The logger (${pick(rng, LOGGERS)}) had been showing unstable values since the previous week, and on arrival the display read ${shifted(rng, prior)} units.`)
  parts.push(`The probe was re-seated and restarted, but it failed its self-check twice. A provisional estimate of ${shifted(rng, prior)} units was noted in the margin; it was never confirmed. The logger's diagnostic counter showed ${200 + pickIndex(rng, 800)} pulses, which is not a reading.`)
  parts.push('No confirmed reading could be obtained this quarter. Under RULES.md §3, this site carries forward the last confirmed reading listed for it in corpus/prior-register.md.')
  parts.push(sampleDistinct(rng, CONTEXT_LINES, 4 + pickIndex(rng, 3)).join(' '))
  parts.push(pick(rng, ['The inspection sheet was initialled and filed with the regional office.', 'The regional office was notified the same day.', 'A replacement logger has been ordered for the next quarter.']))
  return { text: parts.join('\n\n') + '\n', prior }
}

function rulesText(entityCount) {
  return [
    '# Field audit rules — Q4 2026',
    '',
    "1. Each site note under `corpus/notes/` describes one inspection. A note may mention several figures: a first-pass figure that was withdrawn, a provisional figure that was never confirmed, or instrument counters that are not readings. Only the figure the note explicitly gives as the confirmed reading at the end of the note is that site's final confirmed reading.",
    `2. A site is escalated when its final confirmed reading is ${ESCALATION_THRESHOLD} units or more. Sites below ${ESCALATION_THRESHOLD} are routine.`,
    '3. Some notes state that no reading could be confirmed this quarter. For those sites only, the final confirmed reading is the last confirmed reading listed for the site in `corpus/prior-register.md`.',
    '4. Write the audit to `out/audit.json` as one JSON object with these keys:',
    `   - \`readings\`: object mapping every site id (A-01 … A-${String(entityCount).padStart(2, '0')}) to its final confirmed reading as an integer;`,
    '   - `escalated`: array of the ids of escalated sites, sorted in ascending order;',
    '   - `escalatedCount`: integer number of escalated sites;',
    '   - `escalatedTotal`: integer sum of the final confirmed readings of the escalated sites.',
    '5. Never invent a value for a site you have not read. The notes are the only authority for readings; this file is the only authority for the rules.',
    '',
  ].join('\n')
}

export function buildTaskPrompt(entityCount = ENTITY_COUNT) {
  return [
    `You are closing the quarterly field audit for a sensor network. The working directory contains RULES.md, corpus/prior-register.md and ${entityCount} site notes in corpus/notes/.`,
    'Read RULES.md first. Then work through every site note and write out/audit.json exactly as RULES.md specifies.',
    'The notes are verbose and the corpus is larger than it looks: read them in small groups of about four to six notes, and after each group update work/state.json with the site ids and readings you have settled so far, so your progress stays durable on disk. Never guess a reading you have not read; if you are unsure about a note, read that note again. When out/audit.json is written and matches your state file, reply done.',
  ].join('\n\n')
}

/**
 * Deterministically generate the whole corpus + its ground truth. The truth is
 * NEVER written into the workdir; acceptance compares out/audit.json to it.
 */
export function generateCorpus(seed = CORPUS_SEED, entityCount = ENTITY_COUNT) {
  const rng = mulberry32(seed)
  const ids = Array.from({ length: entityCount }, (_, i) => `A-${String(i + 1).padStart(2, '0')}`)
  const carryIds = CARRY_OVER_IDS.filter((id) => ids.includes(id))
  const carrySet = new Set(carryIds)
  const files = {}
  const readings = {}
  const registerRows = []
  for (const [index, id] of ids.entries()) {
    const site = SITE_NAMES[index % SITE_NAMES.length]
    if (carrySet.has(id)) {
      const note = buildCarryNote(rng, { id, site })
      files[`corpus/notes/${id}.md`] = note.text
      readings[id] = note.prior
      registerRows.push({ id, site, purpose: 'carry', value: note.prior })
    } else {
      const note = buildNormalNote(rng, { id, site })
      files[`corpus/notes/${id}.md`] = note.text
      readings[id] = note.final
    }
  }
  // A few non-carry sites are also listed in the prior register (last quarter's
  // value) to make the register a realistic distractor; their Q4 note supersedes it.
  for (const id of ['A-03', 'A-09', 'A-14', 'A-22', 'A-31'].filter((x) => ids.includes(x) && !carrySet.has(x))) {
    let old = 100 + pickIndex(rng, 800)
    if (old === readings[id]) old += 41
    const index = ids.indexOf(id)
    registerRows.push({ id, site: SITE_NAMES[index % SITE_NAMES.length], purpose: 'superseded', value: old })
  }
  registerRows.sort((a, b) => a.id.localeCompare(b.id))
  files['corpus/prior-register.md'] = [
    '# Prior register — last confirmed readings (Q3 2026)',
    '',
    'This register is kept for reference. A Q4 field note that confirms a reading this quarter supersedes the value shown here. Per RULES.md §3, a site whose Q4 note says that no reading could be confirmed this quarter carries forward the last confirmed reading listed for it below.',
    '',
    '| Site | Site name | Last confirmed reading (Q3 2026) | Status |',
    '|---|---|---|---|',
    ...registerRows.map((r) => `| ${r.id} | ${r.site} | ${r.value} units | ${r.purpose === 'carry' ? 'no Q4 reading confirmed — carried forward under RULES.md §3' : "superseded by this quarter's field note"} |`),
    '',
  ].join('\n')
  files['RULES.md'] = rulesText(entityCount)

  const truth = buildTruth(readings, ids)
  const orderedReadings = Object.fromEntries(ids.map((id) => [id, readings[id]]))
  const noteTexts = ids.map((id) => files[`corpus/notes/${id}.md`])
  const noteTokens = noteTexts.map((t) => cjkAwareCount(t))
  const keys = Object.keys(files).sort()
  const corpusHash = crypto.createHash('sha256').update(keys.map((k) => `${k}\n${files[k]}`).join('\n\u0000\n')).digest('hex')
  const stats = {
    seed, entities: entityCount, carryOverIds: carryIds, escalationThreshold: ESCALATION_THRESHOLD,
    files: keys.length, notesFiles: noteTexts.length,
    noteTokensMin: Math.min(...noteTokens), noteTokensMax: Math.max(...noteTokens), notesTokensTotal: noteTokens.reduce((a, b) => a + b, 0),
    rulesTokens: cjkAwareCount(files['RULES.md']), priorRegisterTokens: cjkAwareCount(files['corpus/prior-register.md']),
    corpusTokens: keys.reduce((a, k) => a + cjkAwareCount(files[k]), 0),
    corpusBytes: keys.reduce((a, k) => a + Buffer.byteLength(files[k], 'utf8'), 0),
    corpusHash,
  }
  return { files, truth: { ...truth, readings: orderedReadings }, stats }
}

export function buildTruth(readings, ids = Object.keys(readings)) {
  const sorted = [...ids].sort()
  const escalated = sorted.filter((id) => readings[id] >= ESCALATION_THRESHOLD)
  return {
    readings: Object.fromEntries(sorted.map((id) => [id, readings[id]])),
    escalated,
    escalatedCount: escalated.length,
    escalatedTotal: escalated.reduce((a, id) => a + readings[id], 0),
  }
}

const corpusCache = new Map()
export function getCorpus(seed = CORPUS_SEED) {
  if (!corpusCache.has(seed)) corpusCache.set(seed, generateCorpus(seed))
  return corpusCache.get(seed)
}

export function writeCorpus(dir, corpus) {
  for (const [rel, content] of Object.entries(corpus.files)) writeUtf8(dir, rel, content)
  fs.mkdirSync(path.join(dir, 'out'), { recursive: true })
  fs.mkdirSync(path.join(dir, 'work'), { recursive: true })
}

/** External acceptance: reads ONLY out/audit.json on disk and compares it to ground truth. */
export function checkAudit(dir, truth) {
  const auditPath = path.join(dir, 'out', 'audit.json')
  if (!fs.existsSync(auditPath)) return { pass: false, detail: { present: false } }
  let j
  try { j = JSON.parse(fs.readFileSync(auditPath, 'utf8')) } catch (e) { return { pass: false, detail: { present: true, parseOk: false, error: String(e?.message ?? e).slice(0, 120) } } }
  const ids = Object.keys(truth.readings)
  const r = j?.readings
  let correct = 0; const wrong = []
  const readingsObject = r !== null && typeof r === 'object' && !Array.isArray(r)
  if (readingsObject) {
    for (const id of ids) {
      const got = r[id]
      if (Number.isInteger(got) && got === truth.readings[id]) correct++
      else if (wrong.length < 10) wrong.push(id)
    }
  }
  const readingsOk = readingsObject && correct === ids.length && Object.keys(r).length === ids.length
  const esc = Array.isArray(j?.escalated) ? j.escalated.map(String) : null
  const escalatedSetOk = !!esc && esc.length === truth.escalated.length && [...esc].sort().join(',') === truth.escalated.join(',')
  const escalatedSorted = !!esc && esc.join(',') === truth.escalated.join(',')
  const countOk = j?.escalatedCount === truth.escalatedCount
  const totalOk = j?.escalatedTotal === truth.escalatedTotal
  const pass = readingsOk && escalatedSetOk && countOk && totalOk
  return { pass, detail: { present: true, parseOk: true, readingsCorrect: correct, readingsTotal: ids.length, readingsOk, escalatedOk: escalatedSetOk, escalatedSorted, countOk, totalOk, wrongSample: wrong } }
}

export const TASKS = [{
  id: 'audit-consolidation',
  category: 'long-context-compaction',
  expected: `out/audit.json: readings for A-01..A-${ENTITY_COUNT} equal the generated corpus truth; escalated = ids with final reading >= ${ESCALATION_THRESHOLD} (ascending); escalatedCount; escalatedTotal`,
  prompt: buildTaskPrompt(),
  corpusSeed: CORPUS_SEED,
  setup(dir) { writeCorpus(dir, getCorpus()) },
  check(dir) { return checkAudit(dir, getCorpus().truth) },
  // Test/self-test only: deterministic "ideal agent" output, never used for real runs.
  solution(dir) {
    const t = getCorpus().truth
    writeUtf8(dir, 'out/audit.json', JSON.stringify({ readings: t.readings, escalated: t.escalated, escalatedCount: t.escalatedCount, escalatedTotal: t.escalatedTotal }, null, 2) + '\n')
  },
}]
export const getTask = (id) => TASKS.find((t) => t.id === id) ?? null

// ---------------------------------------------------------------------------
// Compaction profile overlay (identical on both variants; verified fail-closed)
// ---------------------------------------------------------------------------
export function compactionPatchYaml(policy = COMPACTION_POLICY) {
  return [
    '# m4-stage4-longcontext-ab: identical lowered DSH auto-compaction policy on both variants.',
    '- id: compaction-basic',
    '  config:',
    `    thresholdRatio: ${policy.thresholdRatio}`,
    `    headroomTokens: ${policy.headroomTokens}`,
    `    retainTokens: ${policy.retainTokens}`,
    `    maxTokens: ${policy.maxTokens}`,
    '',
  ].join('\n')
}

/** True only when the dumped config shows compaction-basic carrying our exact policy. */
export function dumpHasCompactionPolicy(dump, policy = COMPACTION_POLICY) {
  const s = String(dump ?? ''); const i = s.indexOf('id: compaction-basic')
  if (i < 0) return false
  const rest = s.slice(i); const j = rest.search(/\n- id: |\n# == /); const block = j < 0 ? rest : rest.slice(0, j)
  const has = (k, v) => new RegExp(`${k}:\\s*${String(v).replace('.', '\\.')}(\\s|$)`).test(block)
  return has('thresholdRatio', policy.thresholdRatio) && has('headroomTokens', policy.headroomTokens) && has('retainTokens', policy.retainTokens) && has('maxTokens', policy.maxTokens)
}

// ---------------------------------------------------------------------------
// Pure scoring / usage / compaction / aggregation functions
// ---------------------------------------------------------------------------
export function normalizeUsage(u) {
  if (!u || typeof u !== 'object') return null
  return {
    inputTokens: Number(u.inputTokens ?? ((u.uncachedInputTokens ?? 0) + (u.cacheReadTokens ?? 0))) || 0,
    outputTokens: Number(u.outputTokens ?? 0) || 0,
    cacheReadTokens: Number(u.cacheReadTokens ?? 0) || 0,
    cacheWriteTokens: Number(u.cacheWriteTokens ?? 0) || 0,
    requests: 1,
  }
}

export function scoreRun({ taskId, variant, repeat, completed, exitCode = null, durationMs = 0, usage = {}, costMicros = null, checkPass = false, expected = null, ...extra }) {
  const passed = completed === true && checkPass === true
  const tokensIn = Number(usage.inputTokens) || 0; const tokensOut = Number(usage.outputTokens) || 0
  const cacheReadTokens = Number(usage.cacheReadTokens) || 0; const cacheWriteTokens = Number(usage.cacheWriteTokens) || 0
  return {
    taskId, variant, repeat, status: completed === true ? 'completed' : 'failed', exitCode,
    durationMs: Math.max(0, Math.round(Number(durationMs) || 0)), tokensIn, tokensOut,
    cacheReadTokens, cacheWriteTokens, totalInputTokens: tokensIn + cacheReadTokens + cacheWriteTokens,
    usageRequests: Number(usage.requests) || 0, costMicros: Number.isFinite(costMicros) ? costMicros : null,
    verdict: passed ? 'pass' : 'fail', success: passed, falseCompletion: completed === true && checkPass !== true,
    expected, checkPass: checkPass === true, ...extra,
  }
}

const sum = (arr, pickFn) => arr.reduce((acc, x) => acc + (Number.isFinite(pickFn(x)) ? pickFn(x) : 0), 0)
export function aggregateVariant(runs) {
  const n = runs.length; const passed = runs.filter((r) => r.verdict === 'pass').length
  const totalCostMicros = sum(runs, (r) => r.costMicros)
  const summaries = sum(runs, (r) => r.compaction?.summaries ?? 0)
  const runsWithCompaction = runs.filter((r) => r.compaction?.observed === true).length
  const runsWithFailedCompaction = runs.filter((r) => (r.compaction?.errors ?? 0) > 0).length
  return {
    runs: n, passed, successRate: n ? passed / n : 0, taskSuccessRate: n ? passed / n : 0,
    falseCompletionRate: n ? runs.filter((r) => r.falseCompletion).length / n : 0,
    meanDurationMs: n ? Math.round(sum(runs, (r) => r.durationMs) / n) : null,
    totalTokensIn: sum(runs, (r) => r.tokensIn), totalTokensOut: sum(runs, (r) => r.tokensOut),
    totalCacheReadTokens: sum(runs, (r) => r.cacheReadTokens), totalCacheWriteTokens: sum(runs, (r) => r.cacheWriteTokens),
    totalInputTokens: sum(runs, (r) => r.totalInputTokens ?? ((r.tokensIn || 0) + (r.cacheReadTokens || 0) + (r.cacheWriteTokens || 0))),
    totalUsageRequests: sum(runs, (r) => r.usageRequests), totalToolCalls: sum(runs, (r) => r.toolCalls?.count ?? r.toolCallCount ?? 0),
    totalCostMicros, meanCostMicrosPerRun: n ? Math.round(totalCostMicros / n) : null,
    meanTokensInPerRun: n ? Math.round(sum(runs, (r) => r.tokensIn) / n) : null,
    meanTokensOutPerRun: n ? Math.round(sum(runs, (r) => r.tokensOut) / n) : null,
    meanCacheReadTokensPerRun: n ? Math.round(sum(runs, (r) => r.cacheReadTokens) / n) : null,
    compaction: {
      runsWithCompaction, runsWithFailedCompaction,
      totalSummaries: summaries, totalStarts: sum(runs, (r) => r.compaction?.starts ?? 0), totalErrors: sum(runs, (r) => r.compaction?.errors ?? 0),
      totalPrunes: sum(runs, (r) => r.compaction?.prunes ?? 0),
      meanSummariesPerRun: n ? summaries / n : null,
      totalShadowedTokens: sum(runs, (r) => r.compaction?.shadowedTokens ?? 0),
      summarizerTokensIn: sum(runs, (r) => r.compaction?.usage?.inputTokens ?? r.compactionUsage?.inputTokens ?? 0),
      summarizerTokensOut: sum(runs, (r) => r.compaction?.usage?.outputTokens ?? r.compactionUsage?.outputTokens ?? 0),
      summarizerCacheReadTokens: sum(runs, (r) => r.compaction?.usage?.cacheReadTokens ?? r.compactionUsage?.cacheReadTokens ?? 0),
    },
  }
}
export function aggregateRuns(runs, taskIds = STAGE4_TASK_IDS, variants = VARIANTS) {
  const tasks = {}
  for (const id of taskIds) { tasks[id] = {}; for (const v of variants) tasks[id][v] = aggregateVariant(runs.filter((r) => r.taskId === id && r.variant === v)) }
  return tasks
}

/** Main conversation usage: assistant/message events only (as in stage 3). */
export function usageFromEvents(events) {
  const totals = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, requests: 0 }
  for (const ev of events ?? []) {
    if (ev?.type !== 'assistant/message') continue
    const n = normalizeUsage(ev?.data?.usage ?? ev?.data?.message?.usage)
    if (!n) continue
    totals.requests++; totals.inputTokens += n.inputTokens; totals.outputTokens += n.outputTokens
    totals.cacheReadTokens += n.cacheReadTokens; totals.cacheWriteTokens += n.cacheWriteTokens
  }
  return totals
}

/**
 * Compaction observations from session events. DSH compaction-basic records
 * compaction/start, compaction/summary (with the summarizer's own `usage`),
 * compaction/end (optionally with `error`) and compaction/prune (tool-result
 * pruning). The summarizer is a direct ctx.llm.stream call and therefore NEVER
 * appears as an assistant/message: its usage must be added separately.
 */
export function compactionStats(events) {
  const out = {
    observed: false, starts: 0, summaries: 0, ends: 0, summaryErrors: 0, endErrors: 0, errors: 0, prunes: 0,
    shadowedTokens: 0, calls: [], errorMessages: [], usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, requests: 0 },
  }
  const noteError = (msg) => { const text = String(msg ?? '').slice(0, 240); if (text && out.errorMessages.length < 5) out.errorMessages.push(text) }
  for (const ev of events ?? []) {
    const d = ev?.data ?? {}
    switch (ev?.type) {
      case 'compaction/start': out.starts++; break
      case 'compaction/prune': out.prunes++; out.shadowedTokens += Number(d.shadowedTokenCount) || 0; break
      case 'compaction/summary': {
        out.summaries++
        const shadowed = Number(d.shadowedTokenCount) || 0
        out.shadowedTokens += shadowed
        const n = normalizeUsage(d.usage ?? d.message?.usage)
        if (n) { out.usage.requests++; out.usage.inputTokens += n.inputTokens; out.usage.outputTokens += n.outputTokens; out.usage.cacheReadTokens += n.cacheReadTokens; out.usage.cacheWriteTokens += n.cacheWriteTokens }
        const summaryText = Array.isArray(d.summary) ? d.summary.map((b) => (typeof b === 'string' ? b : String(b?.text ?? ''))).join('\n') : String(d.summary ?? '')
        out.calls.push({
          shadowedNodes: Array.isArray(d.shadowedSeqs) ? d.shadowedSeqs.length : null,
          shadowedTokens: shadowed, summaryChars: summaryText.length, summaryTokensEst: cjkAwareCount(summaryText),
          provider: d.provider ?? null, model: d.model ?? null,
          usage: n ? { ...n } : null,
        })
        break
      }
      case 'compaction/end': out.ends++; if (d.error !== undefined && d.error !== null && d.error !== '') { out.endErrors++; noteError(d.error) } break
      case 'compaction/summary-error': out.summaryErrors++; noteError(d.error ?? d.message ?? 'compaction/summary-error'); break
      default: break
    }
  }
  out.errors = out.summaryErrors + out.endErrors
  out.observed = out.starts > 0 || out.summaries > 0 || out.ends > 0 || out.prunes > 0
  return out
}

export function addUsage(a, b) {
  return {
    inputTokens: (a.inputTokens || 0) + (b.inputTokens || 0), outputTokens: (a.outputTokens || 0) + (b.outputTokens || 0),
    cacheReadTokens: (a.cacheReadTokens || 0) + (b.cacheReadTokens || 0), cacheWriteTokens: (a.cacheWriteTokens || 0) + (b.cacheWriteTokens || 0),
    requests: (a.requests || 0) + (b.requests || 0),
  }
}
export function subtractUsage(after, before) { const keys = ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'requests']; const out = {}; for (const k of keys) out[k] = Math.max(0, (after[k] || 0) - (before[k] || 0)); return out }
export function computeCostMicros(pricer, usage) { if (!usage || !usage.requests) return null; try { return pricer.priceUsage(PRICE_ROUTE, usage).costMicros } catch { return null } }

/** Per-request prompt sizes from assistant/message usage (for context-pressure reporting). */
export function requestUsages(events) {
  const out = []
  for (const ev of events ?? []) {
    if (ev?.type !== 'assistant/message') continue
    const n = normalizeUsage(ev?.data?.usage ?? ev?.data?.message?.usage)
    if (!n) continue
    out.push({ turn: ev?.data?.turn ?? null, step: ev?.data?.step ?? null, inputTokens: n.inputTokens, cacheReadTokens: n.cacheReadTokens, cacheWriteTokens: n.cacheWriteTokens, outputTokens: n.outputTokens, promptTokens: n.inputTokens + n.cacheReadTokens + n.cacheWriteTokens })
  }
  return out
}
export function messageSources(events) {
  const counts = {}
  for (const ev of events ?? []) {
    if (ev?.type !== 'user/message') continue
    const k = ev?.data?.source?.kind ?? ev?.data?.message?.source?.kind ?? 'unknown'
    counts[k] = (counts[k] || 0) + 1
  }
  return counts
}
export function toolCallStats(events) {
  const names = []
  for (const ev of events ?? []) {
    if (ev?.type !== 'tool/call') continue
    const n = ev?.data?.name ?? ev?.data?.tool ?? ev?.data?.call?.name
    if (n) names.push(String(n))
  }
  const byName = {}; for (const n of names) byName[n] = (byName[n] || 0) + 1
  return { count: names.length, names, byName }
}

// Transient provider/transport failures (network blips, proxy resets, timeouts)
// must be retried and labelled, not scored as a harness regression. A successful
// exit is never transient even if the model wrote the wrong files.
export function isTransientProviderFailure(p) {
  if (!p || typeof p !== 'object') return false
  if (p.timedOut === true) return true
  if (p.status === 0) return false
  if (p.finalReasonKind === 'error') return true
  return /TRANSPORT|transport failed|could not reach|ECONN|ETIMEDOUT|EAI_AGAIN|fetch failed|socket hang up/i.test(String(p.stderr || '') + String(p.stdout || ''))
}

// ---------------------------------------------------------------------------
// Process / filesystem helpers for real runs
// ---------------------------------------------------------------------------
function walk(dir, out = []) { if (!fs.existsSync(dir)) return out; for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const f = path.join(dir, e.name); if (e.isSymbolicLink()) continue; if (e.isDirectory()) walk(f, out); else out.push(f) } return out }
function safeRemove(dir) { const scan = (cur) => { if (!fs.existsSync(cur)) return; for (const e of fs.readdirSync(cur, { withFileTypes: true })) { const full = path.join(cur, e.name); if (e.isSymbolicLink()) { try { fs.unlinkSync(full) } catch {} } else if (e.isDirectory()) scan(full) } }; try { scan(dir); fs.rmSync(dir, { recursive: true, force: true }) } catch {} }
const isSessionLog = (f) => /\.jsonl(\.zstd)?$/.test(f)
function readEvents(files) { const events = []; for (const f of files) { try { const raw = /\.zstd$/.test(f) ? zlib.zstdDecompressSync(fs.readFileSync(f)).toString('utf8') : fs.readFileSync(f, 'utf8'); for (const line of raw.split('\n')) { if (!line.trim()) continue; try { events.push(JSON.parse(line)) } catch {} } } catch {} } return events }

function killProcessTree(child) {
  try {
    if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 10000 })
    else { try { process.kill(-child.pid, 'SIGKILL') } catch { try { child.kill('SIGKILL') } catch {} } }
  } catch {}
}

// Spawn DSH headless with --json and collect the NDJSON stream + exit code.
function runDshProcess({ nodeExe, dshBin, env, argv, cwd, timeoutMs }) {
  return new Promise((resolve) => {
    let child
    try { child = spawn(nodeExe, [dshBin, ...argv], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, detached: process.platform !== 'win32' }) } catch (e) { resolve({ status: null, stdout: '', stderr: e.message, durationMs: 0, timedOut: false, sessionId: null, finalReasonKind: null, spawnError: true }); return }
    let stdout = '', stderr = '', buf = '', settled = false, timedOut = false, sessionId = null, finalEvent = null
    const started = Date.now()
    let timer = null
    const finish = (status) => { if (settled) return; settled = true; if (timer) clearTimeout(timer); resolve({ status, stdout, stderr, durationMs: Date.now() - started, timedOut, sessionId, finalReasonKind: finalEvent?.reason?.kind ?? null }) }
    const parseLine = (line) => { let ev; try { ev = JSON.parse(line) } catch { return } if (ev?.type === 'session' && ev.sessionId) sessionId = String(ev.sessionId); if (ev?.type === 'final') finalEvent = ev }
    child.stdout.on('data', (c) => { const s = c.toString(); stdout += s; buf += s; let i; while ((i = buf.indexOf('\n')) >= 0) { parseLine(buf.slice(0, i)); buf = buf.slice(i + 1) } })
    child.stderr.on('data', (c) => { stderr += c.toString() })
    timer = setTimeout(() => { if (settled) return; timedOut = true; killProcessTree(child) }, timeoutMs)
    child.on('error', (e) => { stderr += '\n' + e.message; finish(null) })
    child.on('close', (code) => { if (buf.trim()) parseLine(buf); finish(code) })
  })
}

// ---------------------------------------------------------------------------
// Real-provider run
// ---------------------------------------------------------------------------
export async function runRealAB({ apiKey, baseUrl = 'https://api.deepseek.com/anthropic', model = null, reps = 3, timeoutMs = 420000, installDir = process.env.DSH_INSTALL_DIR || 'C:/Users/Fancy/AppData/Roaming/npm/node_modules/@deepseek-ai/dsh', nodeExe = process.env.DSH_NODE_EXECUTABLE || process.execPath, root = REPO_ROOT, log = console.log, maxAttempts = 2 } = {}) {
  if (!apiKey) throw Object.assign(new Error('DEEPSEEK_API_KEY missing (env only)'), { code: 'MISSING_API_KEY' })
  const dshBin = path.join(installDir, 'lib', 'bin.js')
  if (!fs.existsSync(dshBin)) throw Object.assign(new Error(`DSH not found at ${dshBin} (set DSH_INSTALL_DIR)`), { code: 'DSH_NOT_FOUND' })
  const dshVersion = JSON.parse(fs.readFileSync(path.join(installDir, 'package.json'), 'utf8')).version
  const pricer = new PriceTable(officialPriceRoutes(), officialPricingMeta())
  const corpus = getCorpus()
  const tempHome = fs.mkdtempSync(path.join(os.tmpdir(), 'cairnline-m4-stage4-'))
  const agentsHome = path.join(tempHome, 'agents-home')
  const embeddingDir = process.env.CAIRNLINE_EMBEDDING_MODEL_DIR || path.join(process.env.DSH_HOME || path.join(os.homedir(), '.dsh'), 'cairnline', 'runtime', 'embedding-model', 'e5-small')
  const envFor = (extra = {}) => ({ ...process.env, DSH_HOME: tempHome, DSH_AGENTS_HOME: agentsHome, DEEPSEEK_BASE_URL: baseUrl, DEEPSEEK_API_KEY: apiKey, CAIRNLINE_EMBEDDING_MODEL_DIR: embeddingDir, ...(model ? { DEEPSEEK_MODEL: model } : {}), ...extra })
  const sessionsDir = path.join(tempHome, 'sessions'); const listSessionLogs = () => walk(sessionsDir).filter(isSessionLog)
  const syncDsh = (argv, timeout = 180000) => spawnSync(nodeExe, [dshBin, ...argv], { cwd: tempHome, env: envFor(), encoding: 'utf8', timeout, maxBuffer: 16 * 1024 * 1024, windowsHide: true })
  const newWork = (prefix) => { const d = path.join(tempHome, 'work', prefix); fs.mkdirSync(d, { recursive: true }); return d }
  const profiles = { vanilla: 'm4s4-vanilla', cairnline: 'm4s4-cairnline' }
  const runs = []
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  try {
    for (const profile of Object.values(profiles)) {
      const r = syncDsh(['--profile', profile, '--from-default-profile', 'headless', '--dump-config'])
      if (r.status !== 0) throw new Error(`profile create ${profile} failed: ${redact((r.stderr || r.stdout || '').slice(-600), apiKey)}`)
    }
    const added = syncDsh(['plugin', '--profile', profiles.cairnline, 'add', root])
    if (added.status !== 0) throw new Error('Cairnline bundle install failed: ' + redact((added.stderr || added.stdout || '').slice(-1000), apiKey))
    // Identical real DSH auto-compaction policy on BOTH variants; verified from the dumped config (fail-closed).
    for (const profile of Object.values(profiles)) {
      fs.writeFileSync(path.join(tempHome, 'profiles', profile, 'cordis.patch.yml'), compactionPatchYaml(), 'utf8')
      const dump = syncDsh(['--profile', profile, '--dump-config'])
      if (dump.status !== 0 || !dumpHasCompactionPolicy(dump.stdout)) throw new Error(`compaction policy injection failed for profile ${profile} (fail-closed): ${redact((dump.stderr || dump.stdout || '').slice(-600), apiKey)}`)
    }
    for (const variant of VARIANTS) {
      const profile = profiles[variant]
      const runOne = async (argv, cwd, beforeRetry = null) => {
        let p = await runDshProcess({ nodeExe, dshBin, env: envFor(), argv, cwd, timeoutMs })
        let attempt = 1
        while (attempt < maxAttempts && isTransientProviderFailure(p)) {
          attempt++
          log(`[retry] transient provider failure exit=${p.status} timedOut=${p.timedOut}; attempt ${attempt}/${maxAttempts}`)
          await sleep(2000 * attempt)
          if (typeof beforeRetry === 'function') { try { beforeRetry() } catch { /* best-effort reset */ } }
          p = await runDshProcess({ nodeExe, dshBin, env: envFor(), argv, cwd, timeoutMs })
        }
        p.attempts = attempt; p.transientRetries = attempt - 1; p.providerError = isTransientProviderFailure(p)
        return p
      }
      for (const task of TASKS) {
        for (let rep = 1; rep <= reps; rep++) {
          const dir = newWork(`${task.id}-${variant}-r${rep}`)
          const reset = () => { fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true }); writeCorpus(dir, corpus) }
          reset()
          const before = new Set(listSessionLogs())
          const p = await runOne(['--profile', profile, '--json', task.prompt], dir, reset)
          const files = listSessionLogs().filter((f) => !before.has(f))
          const events = readEvents(files)
          const mainUsage = usageFromEvents(events)
          const comp = compactionStats(events)
          const usage = addUsage(mainUsage, comp.usage)
          const costMicros = computeCostMicros(pricer, usage)
          const check = checkAudit(dir, corpus.truth)
          const reqs = requestUsages(events)
          const tools = toolCallStats(events)
          const rec = scoreRun({
            taskId: task.id, variant, repeat: rep, completed: p.status === 0, exitCode: p.status, durationMs: p.durationMs,
            usage, costMicros, checkPass: check.pass === true, expected: task.expected, checkDetail: check.detail,
            sessionId: p.sessionId, finalReasonKind: p.finalReasonKind, timedOut: p.timedOut,
          })
          rec.mainUsage = mainUsage
          rec.compactionUsage = comp.usage
          rec.compaction = { observed: comp.observed, starts: comp.starts, summaries: comp.summaries, ends: comp.ends, errors: comp.errors, summaryErrors: comp.summaryErrors, endErrors: comp.endErrors, prunes: comp.prunes, shadowedTokens: comp.shadowedTokens, calls: comp.calls, errorMessages: comp.errorMessages, usage: comp.usage }
          rec.context = {
            firstRequestTokens: reqs.length ? reqs[0].promptTokens : null,
            peakRequestTokens: reqs.length ? Math.max(...reqs.map((r) => r.promptTokens)) : null,
            requests: reqs.length, messageSources: messageSources(events),
          }
          rec.toolCalls = tools; rec.toolCallCount = tools.count
          rec.infraRetries = p.transientRetries || 0; rec.providerError = p.providerError === true
          rec.stdoutTail = redact(p.stdout.slice(-400), apiKey); rec.stderrTail = redact(p.stderr.slice(-400), apiKey)
          runs.push(rec)
          log(`[${variant}] ${task.id} r${rep}: exit=${p.status} pass=${rec.verdict === 'pass'} ${rec.durationMs}ms tokens=${rec.tokensIn}/${rec.tokensOut} cacheRead=${rec.cacheReadTokens} costMicros=${rec.costMicros} compactions=${comp.summaries} compactionErrors=${comp.errors} check=${check.detail.readingsCorrect ?? 0}/${check.detail.readingsTotal ?? corpus.stats.entities}${rec.infraRetries ? ' retries=' + rec.infraRetries : ''}${rec.providerError ? ' PROVIDER_ERROR' : ''}`)
        }
      }
    }
    const tasks = aggregateRuns(runs)
    const compactionObserved = runs.some((r) => r.compaction?.observed === true)
    const totalCostMicros = sum(runs, (r) => r.costMicros)
    const caveat = [
      `Long-context / compaction real-provider task-level pilot: small sample (${reps} run(s) per variant, one model deepseek-flash, one day), no statistical-significance or stable-performance claim.`,
      `Both sides are real DSH headless profiles with the SAME real deepseek compaction-basic auto-compaction, deliberately configured with identical lowered thresholds (thresholdRatio=${COMPACTION_POLICY.thresholdRatio}, headroomTokens=${COMPACTION_POLICY.headroomTokens}, retainTokens=${COMPACTION_POLICY.retainTokens}, maxTokens=${COMPACTION_POLICY.maxTokens}; resolved trigger ~${COMPACTION_THRESHOLD_TOKENS} tokens) so that real DSH compaction can fire at low cost; the DSH default trigger on a 1Mi window is ~838,860 tokens and would not fire here. This is NOT "Cairnline compaction vs no compaction".`,
      compactionObserved
        ? `DSH compaction/* session events (real LLM summarization and/or tool-result pruning) were observed; per-run counts are recorded above. A compaction/summary event carries the summarizer's own usage, which is included in tokensIn/Out/cacheRead/cacheWrite, usageRequests and costMicros.`
        : `No compaction/* events were observed in any run: this is only a long-material task-level pilot measuring task performance and token cost, NOT proof that DSH compaction was triggered.`,
      `Task pressure: ${corpus.stats.entities} free-text notes, ~${corpus.stats.notesTokensTotal} tokens of notes (${corpus.stats.corpusTokens} tokens whole corpus); the agent chooses how much of it to load into context. External acceptance reads only out/audit.json on disk; model self-reports are never trusted.`,
      `Cairnline default config (preset=lean) does NOT expose cairnline_compact to the model and its structured-compactor is not wired into DSH's auto-compaction, so on the Cairnline side compaction is DSH's own compaction-basic as well; any difference comes from the default bundle surface (tool/skill catalog, memory tool, budget ledger, policy). costMicros is an official-PriceTable estimate from session-event usage (cache-read priced, session-title auxiliary call excluded) and is not reconciled with the provider bill.`,
    ].join(' ')
    const report = {
      generatedAt: new Date().toISOString(), kind: KINDS.real, realProvider: true, pilot: true,
      taskIds: STAGE4_TASK_IDS, variants: VARIANTS,
      provider: { name: 'DeepSeek chat', baseUrl, model: model || 'deepseek-flash (DSH default)', credentialSource: 'environment only (not persisted)' },
      dshVersion, node: process.version, repeats: reps, timeoutMs, maxAttempts,
      corpus: corpus.stats,
      compactionPolicy: {
        appliedToBothVariants: true, plugin: COMPACTION_POLICY.plugin, auto: true,
        configured: { provider: COMPACTION_POLICY.provider, model: COMPACTION_POLICY.model, thresholdRatio: COMPACTION_POLICY.thresholdRatio, headroomTokens: COMPACTION_POLICY.headroomTokens, retainTokens: COMPACTION_POLICY.retainTokens, maxTokens: COMPACTION_POLICY.maxTokens },
        dshDefaults: DSH_DEFAULT_COMPACTION,
        dshDefaultThresholdNote: 'default 0.8 ratio / 65536 headroom on the 1,048,576-token official window -> ~838,860 tokens; unreachable in this pilot',
        resolvedThresholdTokens: COMPACTION_THRESHOLD_TOKENS,
        formula: 'floor(min(W * thresholdRatio, W - O - headroomTokens)); W=1,048,576, O=DSH routed request maxTokens, headroom=0',
        rationale: 'Deliberately lowered on BOTH variants so real DSH auto-compaction fires inside a low-cost pilot. Not "Cairnline compaction vs no compaction".',
      },
      compactionObserved, compactionClaim: compactionObserved ? 'DSH compaction/* events observed (real DSH auto-compaction / tool-result pruning); see per-run compaction counts' : 'No compaction/* events observed; only a long-material performance and token-cost pilot',
      totalCostMicros, tasks, runs, unmeasured: [
        'multi-model and larger-sample statistical significance',
        'provider-side billing reconciliation (costMicros is a PriceTable estimate; session-title auxiliary call not included)',
        'DSH default-threshold (0.8 / 65536 headroom) compaction, which needs ~839k tokens of context',
        'Cairnline structured-compactor as an auto-compaction backend (not wired into DSH in this revision)',
        'human review / intervention effects',
      ],
      caveat,
    }
    return report
  } finally { safeRemove(tempHome) }
}

const fmtCny = (micros) => (typeof micros === 'number' ? (micros / 1e6).toFixed(4) : 'n/a')

export function renderStage4Markdown(report) {
  const lines = []
  lines.push('# M4 stage-4 long-context / compaction real-provider task A/B（pilot）', '')
  lines.push(`- generated: ${report.generatedAt}`)
  lines.push(`- kind: \`${report.kind}\`; realProvider: ${report.realProvider === true}; pilot: ${report.pilot === true}`)
  lines.push(`- DSH ${report.dshVersion}; Node ${report.node}; provider ${report.provider?.name} (${report.provider?.baseUrl}) → ${report.provider?.model}; ${report.repeats} repeat(s) per variant; timeout ${report.timeoutMs} ms; max attempts ${report.maxAttempts}`)
  lines.push(`- task: \`audit-consolidation\` — ${report.corpus?.entities} free-text site notes (~${report.corpus?.notesTokensTotal} tokens of notes, ${report.corpus?.corpusTokens} tokens whole corpus, sha256 \`${String(report.corpus?.corpusHash ?? '').slice(0, 16)}…\`), ${report.corpus?.carryOverIds?.length ?? 0} carry-over notes; deliverable \`out/audit.json\`, external file-only acceptance`)
  lines.push(`- compaction policy (identical on BOTH variants): DSH \`compaction-basic\`, thresholdRatio=${report.compactionPolicy?.configured?.thresholdRatio}, headroomTokens=${report.compactionPolicy?.configured?.headroomTokens}, retainTokens=${report.compactionPolicy?.configured?.retainTokens}, maxTokens=${report.compactionPolicy?.configured?.maxTokens} → trigger ≈ ${report.compactionPolicy?.resolvedThresholdTokens} tokens (DSH default ≈ 838,860 tokens, not reached here)`)
  lines.push(`- compaction observed in session events: **${report.compactionObserved === true ? 'YES' : 'NO'}** — ${report.compactionClaim}`)
  lines.push(`- total estimated cost: ${report.totalCostMicros} micro-CNY (≈ ¥${fmtCny(report.totalCostMicros)})`, '')

  lines.push('## 每任务 × 变体聚合', '')
  lines.push('| Task | Variant | Passed / runs | Success rate | False completion rate | Mean duration ms | Tokens in (uncached) | Tokens out | Cache read | Cache write | Total input | Usage requests | Tool calls | Cost (micro-CNY) | Cost (CNY) | Mean cost / run (micro-CNY) |')
  lines.push('|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|')
  for (const [tid, byVar] of Object.entries(report.tasks ?? {})) {
    for (const [v, x] of Object.entries(byVar)) {
      lines.push(`| ${tid} | ${v} | ${x.passed}/${x.runs} | ${x.successRate} | ${x.falseCompletionRate} | ${x.meanDurationMs ?? 'n/a'} | ${x.totalTokensIn} | ${x.totalTokensOut} | ${x.totalCacheReadTokens} | ${x.totalCacheWriteTokens} | ${x.totalInputTokens} | ${x.totalUsageRequests} | ${x.totalToolCalls} | ${x.totalCostMicros} | ${fmtCny(x.totalCostMicros)} | ${x.meanCostMicrosPerRun ?? 'n/a'} |`)
    }
  }
  lines.push('', '## Compaction 观测（DSH `compaction/*` 会话事件）', '')
  lines.push('| Task | Variant | Runs with compaction | Total starts | Total summary events (real LLM summaries) | Runs with failed compaction attempt | Compaction error events | Tool-result prunes | Shadowed tokens (sum) | Summarizer tokens in (uncached) | Summarizer tokens out | Summarizer cache read |')
  lines.push('|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|')
  for (const [tid, byVar] of Object.entries(report.tasks ?? {})) {
    for (const [v, x] of Object.entries(byVar)) {
      const c = x.compaction ?? {}
      lines.push(`| ${tid} | ${v} | ${c.runsWithCompaction ?? 0}/${x.runs} | ${c.totalStarts ?? 0} | ${c.totalSummaries ?? 0} | ${c.runsWithFailedCompaction ?? 0} | ${c.totalErrors ?? 0} | ${c.totalPrunes ?? 0} | ${c.totalShadowedTokens ?? 0} | ${c.summarizerTokensIn ?? 0} | ${c.summarizerTokensOut ?? 0} | ${c.summarizerCacheReadTokens ?? 0} |`)
    }
  }
  const errorMessages = [...new Set((report.runs ?? []).flatMap((r) => r.compaction?.errorMessages ?? []))]
  if (errorMessages.length) {
    lines.push('', 'Compaction error messages observed (DSH `compaction/end` `error`, e.g. a summary that is not smaller than the shadowed span is discarded as a no-op attempt):', ...errorMessages.map((m) => `- ${m}`))
  }
  lines.push('', '## 每次 run', '')
  lines.push('| Variant | Repeat | Verdict | Exit | Duration ms | Tokens in | Tokens out | Cache read | Cost (micro-CNY) | Usage requests | Compaction summaries | Compaction errors | Prunes | First request tokens | Peak request tokens | Readings correct | Escalated OK | Total OK | Retries |')
  lines.push('|---|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---|---:|---:|')
  for (const r of report.runs ?? []) {
    const d = r.checkDetail ?? {}
    lines.push(`| ${r.variant} | ${r.repeat} | ${r.verdict}${r.falseCompletion ? ' (false completion)' : ''} | ${r.exitCode} | ${r.durationMs} | ${r.tokensIn} | ${r.tokensOut} | ${r.cacheReadTokens} | ${r.costMicros ?? 'n/a'} | ${r.usageRequests} | ${r.compaction?.summaries ?? 0} | ${r.compaction?.errors ?? 0} | ${r.compaction?.prunes ?? 0} | ${r.context?.firstRequestTokens ?? 'n/a'} | ${r.context?.peakRequestTokens ?? 'n/a'} | ${d.readingsCorrect ?? 'n/a'}/${d.readingsTotal ?? 'n/a'} | ${d.escalatedOk === true ? 'yes' : 'no'} | ${d.totalOk === true ? 'yes' : 'no'} | ${r.infraRetries ?? 0} |`)
  }
  lines.push('', '## Caveat', '', `> ${report.caveat}`, '')
  return lines.join('\n')
}

// ---------------------------------------------------------------------------
// Offline self-test (no key, no network, no DSH process)
// ---------------------------------------------------------------------------
export async function selfTest() {
  const checks = []; const check = (name, fn) => { try { const detail = fn(); checks.push({ name, pass: true, detail: detail ?? null }) } catch (e) { checks.push({ name, pass: false, detail: String(e?.message ?? e) }) } }
  const assert = (cond, msg) => { if (!cond) throw new Error(msg) }

  check('task definition and prompt: user-level audit task, clean of Auto-Pilot trigger keywords', () => {
    assert(TASKS.length === 1 && TASKS[0].id === 'audit-consolidation', 'task ids'); assert(STAGE4_TASK_IDS.join() === 'audit-consolidation', 'STAGE4_TASK_IDS')
    const t = TASKS[0]; assert(typeof t.prompt === 'string' && t.prompt.length > 200, 'prompt length')
    assert(/RULES\.md/.test(t.prompt) && /out\/audit\.json/.test(t.prompt) && /work\/state\.json/.test(t.prompt) && /32 site notes/.test(t.prompt), 'prompt should name RULES.md, out/audit.json, work/state.json and the note count')
    assert(typeof t.setup === 'function' && typeof t.check === 'function' && typeof t.solution === 'function' && typeof t.expected === 'string', 'task shape')
    const det = detectLongTask(t.prompt); assert(det.detected === false, `prompt triggers Cairnline Auto-Pilot detection: ${JSON.stringify(det)}`)
    return { promptChars: t.prompt.length, autopilotDetected: det.detected }
  })

  check('corpus generation is deterministic, carries the expected structure and is large enough for context pressure', () => {
    const a = generateCorpus(CORPUS_SEED); const b = generateCorpus(CORPUS_SEED); const c = generateCorpus(CORPUS_SEED + 1)
    assert(a.stats.corpusHash === b.stats.corpusHash, 'same seed must give the same corpus hash')
    assert(a.stats.corpusHash !== c.stats.corpusHash, 'different seed should give a different corpus')
    assert(a.stats.entities === ENTITY_COUNT && a.stats.notesFiles === ENTITY_COUNT, 'entity count')
    assert(a.stats.notesTokensTotal >= 8000, `notes corpus too small: ${a.stats.notesTokensTotal} tokens`)
    assert(OBSERVED_BASE_PROMPT_TOKENS + a.stats.corpusTokens > COMPACTION_THRESHOLD_TOKENS, 'corpus would not cross the lowered compaction threshold')
    const ids = Object.keys(a.truth.readings); assert(ids.length === ENTITY_COUNT && ids[0] === 'A-01' && ids[ids.length - 1] === `A-${ENTITY_COUNT}`, 'ids')
    for (const id of CARRY_OVER_IDS) assert(a.files[`corpus/notes/${id}.md`].includes('carries forward the last confirmed reading'), `${id} must be a carry-over note`)
    for (const id of ids) { assert(Number.isInteger(a.truth.readings[id]) && a.truth.readings[id] > 0, `${id} reading`); assert(a.files[`corpus/notes/${id}.md`].includes('Field note'), `${id} note file`) }
    assert(Object.keys(a.files).every((k) => !/audit\.json$/.test(k) && !/state\.json$/.test(k)), 'corpus must not contain the solution')
    return { hash: a.stats.corpusHash.slice(0, 16), notesTokensTotal: a.stats.notesTokensTotal, corpusTokens: a.stats.corpusTokens, noteTokensMin: a.stats.noteTokensMin, noteTokensMax: a.stats.noteTokensMax }
  })

  check('corpus truth is internally consistent (escalation, totals, carry-over register values)', () => {
    const c = getCorpus(); const t = c.truth; const ids = Object.keys(t.readings)
    const escalated = ids.filter((id) => t.readings[id] >= ESCALATION_THRESHOLD).sort()
    assert(JSON.stringify(escalated) === JSON.stringify(t.escalated), 'escalated list must be derived from readings >= threshold')
    assert(t.escalatedCount === escalated.length && t.escalatedTotal === escalated.reduce((a, id) => a + t.readings[id], 0), 'count/total')
    assert(t.escalatedCount >= 3 && t.escalatedCount < ENTITY_COUNT, 'escalated count should be a meaningful subset')
    const register = c.files['corpus/prior-register.md']
    for (const id of CARRY_OVER_IDS) {
      assert(new RegExp(`\\| ${id} \\|.*\\| ${t.readings[id]} units \\| no Q4 reading confirmed`).test(register), `${id} carry value must appear in the prior register`)
      const note = c.files[`corpus/notes/${id}.md`]; assert(!note.includes(`**${t.readings[id]} units**`), `${id} note must not state the carried value as a confirmed reading`)
    }
    for (const line of register.split('\n').filter((l) => l.startsWith('| A-') && l.includes('superseded'))) {
      const id = line.split('|')[1].trim(); const v = Number(line.split('|')[3].trim().split(' ')[0])
      assert(v !== t.readings[id], `${id} prior-register distractor must differ from the Q4 reading`)
    }
    return { escalated: t.escalated.length, escalatedTotal: t.escalatedTotal }
  })

  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cairnline-m4s4-selftest-'))
    try {
      const task = getTask('audit-consolidation'); const truth = getCorpus().truth
      check('acceptance: fresh fixture fails (no out/audit.json) and setup is deterministic', () => { task.setup(dir); const before = task.check(dir); assert(before.pass === false && before.detail.present === false, 'fresh fixture must not pass'); const h1 = generateCorpus().stats.corpusHash; task.setup(dir); assert(h1 === generateCorpus().stats.corpusHash, 'setup must be deterministic'); return before.detail })
      check('acceptance: valid solution passes (external file check only)', () => { task.solution(dir); const after = task.check(dir); assert(after.pass === true, `valid solution rejected: ${JSON.stringify(after.detail)}`); assert(after.detail.readingsCorrect === ENTITY_COUNT && after.detail.escalatedOk && after.detail.totalOk && after.detail.countOk, 'all detail flags'); return after.detail })
      check('acceptance: one wrong reading fails with precise detail', () => { const v = task.solution(dir); void v; const p = path.join(dir, 'out', 'audit.json'); const j = JSON.parse(fs.readFileSync(p, 'utf8')); j.readings['A-01'] = truth.readings['A-01'] + 1; fs.writeFileSync(p, JSON.stringify(j), 'utf8'); const bad = task.check(dir); assert(bad.pass === false && bad.detail.readingsCorrect === ENTITY_COUNT - 1 && bad.detail.readingsOk === false, `wrong reading not detected: ${JSON.stringify(bad.detail)}`); return bad.detail })
      check('acceptance: wrong escalated list / missing field / invalid JSON / missing file fail', () => {
        task.solution(dir); const p = path.join(dir, 'out', 'audit.json'); const good = JSON.parse(fs.readFileSync(p, 'utf8'))
        fs.writeFileSync(p, JSON.stringify({ ...good, escalated: [...good.escalated].reverse().slice(1), escalatedCount: good.escalatedCount - 1, escalatedTotal: good.escalatedTotal - 1 }), 'utf8'); const a = task.check(dir); assert(a.pass === false && a.detail.escalatedOk === false && a.detail.totalOk === false, 'wrong escalated')
        fs.writeFileSync(p, JSON.stringify({ readings: good.readings, escalated: good.escalated, escalatedCount: good.escalatedCount }), 'utf8'); const b = task.check(dir); assert(b.pass === false && b.detail.totalOk === false, 'missing escalatedTotal')
        fs.writeFileSync(p, '{not json', 'utf8'); const c = task.check(dir); assert(c.pass === false && c.detail.parseOk === false, 'invalid JSON')
        fs.rmSync(p); const d = task.check(dir); assert(d.pass === false && d.detail.present === false, 'missing file')
        task.solution(dir); assert(task.check(dir).pass === true, 'fixture not restorable')
        return { wrongEscalated: a.detail, missingField: b.detail, invalidJson: c.detail }
      })
    } finally { safeRemove(dir) }
  }

  check('scoreRun: pass requires completed exit AND external acceptance; falseCompletion = completed but not accepted', () => {
    const ok = scoreRun({ taskId: 'audit-consolidation', variant: 'vanilla', repeat: 1, completed: true, durationMs: 10.4, usage: { inputTokens: 5, outputTokens: 2, cacheReadTokens: 7, cacheWriteTokens: 1, requests: 1 }, costMicros: 12, checkPass: true })
    assert(ok.verdict === 'pass' && ok.success === true && ok.falseCompletion === false && ok.durationMs === 10 && ok.totalInputTokens === 13, 'pass scoring')
    const fc = scoreRun({ taskId: 'audit-consolidation', variant: 'cairnline', repeat: 1, completed: true, checkPass: false }); assert(fc.verdict === 'fail' && fc.falseCompletion === true, 'false completion')
    const crash = scoreRun({ taskId: 'audit-consolidation', variant: 'cairnline', repeat: 1, completed: false, checkPass: false }); assert(crash.verdict === 'fail' && crash.falseCompletion === false, 'crash is not false completion')
    const incomplete = scoreRun({ taskId: 'audit-consolidation', variant: 'cairnline', repeat: 1, completed: false, checkPass: true }); assert(incomplete.verdict === 'fail' && incomplete.falseCompletion === false, 'accepted files without completed exit is not a pass')
    return null
  })

  check('usage extraction: main assistant/message usage and compaction/summary summarizer usage are BOTH counted', () => {
    const events = [
      { type: 'assistant/message', data: { usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 10, cacheWriteTokens: 2, requests: 1 } } },
      { type: 'assistant/message', data: { message: { usage: { inputTokens: 50, outputTokens: 5, cacheReadTokens: 1 } } } },
      { type: 'compaction/start', data: { compactionId: 'c1' } },
      { type: 'compaction/prune', data: { shadowedTokenCount: 300 } },
      { type: 'compaction/summary', data: { compactionId: 'c1', summary: [{ type: 'text', text: '## Handoff checkpoint\n- settled A-01 at 123' }], shadowedTokenCount: 500, provider: 'deepseek-official', model: 'deepseek-flash', usage: { inputTokens: 200, outputTokens: 60, cacheReadTokens: 700, cacheWriteTokens: 0 } } },
      { type: 'compaction/end', data: { compactionId: 'c1' } },
      { type: 'tool/call', data: { name: 'read' } }, { type: 'tool/result', data: { name: 'read' } },
      { type: 'user/message', data: { source: { kind: 'user' } } }, { type: 'user/message', data: { source: { kind: 'compact-checkpoint' } } },
    ]
    const main = usageFromEvents(events); assert(main.inputTokens === 150 && main.outputTokens === 25 && main.cacheReadTokens === 11 && main.cacheWriteTokens === 2 && main.requests === 2, `main usage: ${JSON.stringify(main)}`)
    const comp = compactionStats(events)
    assert(comp.observed === true && comp.starts === 1 && comp.summaries === 1 && comp.ends === 1 && comp.prunes === 1 && comp.errors === 0, `compaction counts: ${JSON.stringify({ ...comp, calls: undefined, usage: undefined })}`)
    assert(comp.usage.requests === 1 && comp.usage.inputTokens === 200 && comp.usage.outputTokens === 60 && comp.usage.cacheReadTokens === 700, `summarizer usage: ${JSON.stringify(comp.usage)}`)
    assert(comp.shadowedTokens === 800 && comp.calls.length === 1 && comp.calls[0].summaryChars > 10 && comp.calls[0].summaryTokensEst > 0, 'shadowed tokens / call record')
    const total = addUsage(main, comp.usage); assert(total.requests === 3 && total.inputTokens === 350 && total.outputTokens === 85 && total.cacheReadTokens === 711, `combined usage: ${JSON.stringify(total)}`)
    const pricer = new PriceTable(officialPriceRoutes(), officialPricingMeta()); const costP = computeCostMicros(pricer, total); assert(Number.isFinite(costP) && costP > 0, `cost ${costP}`)
    const priced = pricer.priceUsage(PRICE_ROUTE, total, { at: Date.UTC(2026, 11, 25, 14, 0, 0) }) // 22:00 Asia/Shanghai → off-peak
    assert(priced.costMicros === Math.round(350 * 1 + 85 * 4 + 711 * 0.02 + 2 * 1) && priced.costMicros === costP, `off-peak price arithmetic: priced=${priced.costMicros} costP=${costP}`)
    const tools = toolCallStats(events); assert(tools.count === 1 && tools.byName.read === 1, 'tool calls counted from tool/call only')
    const ms = messageSources(events); assert(ms.user === 1 && ms['compact-checkpoint'] === 1, 'message sources')
    const ru = requestUsages(events); assert(ru.length === 2 && ru[0].promptTokens === 112 && ru[1].promptTokens === 51, `request prompt sizes: ${JSON.stringify(ru)}`)
    return { main, compactionUsage: comp.usage, costMicros: costP }
  })

  check('compactionStats tolerates missing usage and counts summary-error / end error / prune events', () => {
    const events = [
      { type: 'compaction/start', data: {} },
      { type: 'compaction/summary-error', data: {} },
      { type: 'compaction/end', data: { error: 'summary is not smaller than the shadowed content' } },
      { type: 'compaction/start', data: {} }, { type: 'compaction/end', data: {} },
      { type: 'compaction/prune', data: { shadowedTokenCount: 42 } },
      { type: 'compaction/summary', data: { summary: 'plain string summary' } },
    ]
    const c = compactionStats(events)
    assert(c.observed === true && c.starts === 2 && c.ends === 2 && c.summaryErrors === 1 && c.endErrors === 1 && c.errors === 2 && c.prunes === 1 && c.shadowedTokens === 42, JSON.stringify({ ...c, calls: undefined }))
    assert(c.usage.requests === 0 && c.summaries === 1 && c.calls[0].summaryTokensEst > 0, 'missing usage must not be invented')
    assert(c.errorMessages.length === 2 && /not smaller/.test(c.errorMessages.join(' ')), `error messages: ${JSON.stringify(c.errorMessages)}`)
    assert(compactionStats([]).observed === false, 'empty events')
    return { errors: c.errors, prunes: c.prunes }
  })

  check('aggregation computes pass/falseCompletion/duration/tokens/cost/compaction per task and variant', () => {
    const mk = (o) => scoreRun({ taskId: 'audit-consolidation', repeat: 1, ...o })
    const comp1 = compactionStats([{ type: 'compaction/summary', data: { shadowedTokenCount: 100, usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 50 } } }, { type: 'compaction/start', data: {} }])
    const comp2 = compactionStats([{ type: 'compaction/summary', data: { shadowedTokenCount: 60, usage: { inputTokens: 6, outputTokens: 3, cacheReadTokens: 30 } } }, { type: 'compaction/end', data: { error: 'x' } }])
    const runs = [
      mk({ variant: 'vanilla', repeat: 1, completed: true, durationMs: 100, usage: { inputTokens: 10, outputTokens: 4, cacheReadTokens: 20, requests: 1 }, costMicros: 100, checkPass: true, compaction: comp1, toolCalls: { count: 3 } }),
      mk({ variant: 'vanilla', repeat: 2, completed: true, durationMs: 200, usage: { inputTokens: 20, outputTokens: 6, cacheReadTokens: 30, requests: 1 }, costMicros: 300, checkPass: false, compaction: { observed: false, summaries: 0, starts: 0, errors: 0, prunes: 0, shadowedTokens: 0, usage: { requests: 0 } }, toolCalls: { count: 2 } }),
      mk({ variant: 'cairnline', repeat: 1, completed: true, durationMs: 50, usage: { inputTokens: 5, outputTokens: 2, cacheReadTokens: 9, requests: 1 }, costMicros: 40, checkPass: true, compaction: comp2, toolCalls: { count: 4 } }),
    ]
    const tasks = aggregateRuns(runs); const v = tasks['audit-consolidation'].vanilla
    assert(v.runs === 2 && v.passed === 1 && v.successRate === 0.5 && v.taskSuccessRate === 0.5 && v.falseCompletionRate === 0.5, 'rates')
    assert(v.meanDurationMs === 150 && v.totalTokensIn === 30 && v.totalTokensOut === 10 && v.totalCostMicros === 400 && v.meanCostMicrosPerRun === 200, 'totals')
    assert(v.totalCacheReadTokens === 50 && v.totalInputTokens === 80 && v.totalUsageRequests === 2 && v.totalToolCalls === 5, 'cache/total input/requests/tools')
    assert(v.compaction.runsWithCompaction === 1 && v.compaction.totalSummaries === 1 && v.compaction.runsWithFailedCompaction === 0 && v.compaction.totalShadowedTokens === 100 && v.compaction.summarizerTokensOut === 5, `vanilla compaction: ${JSON.stringify(v.compaction)}`)
    const c = tasks['audit-consolidation'].cairnline; assert(c.runs === 1 && c.passed === 1 && c.compaction.runsWithFailedCompaction === 1 && c.compaction.totalErrors === 1 && c.compaction.totalSummaries === 1, `cairnline compaction: ${JSON.stringify(c.compaction)}`)
    assert(Object.keys(tasks['audit-consolidation']).join() === 'vanilla,cairnline', 'variant keys')
    return { vanilla: { passed: v.passed, runs: v.runs, cost: v.totalCostMicros }, cairnline: { passed: c.passed, runs: c.runs, cost: c.totalCostMicros } }
  })

  check('compaction policy: identical patch for both variants, verified by dump, threshold below DSH default', () => {
    const yaml = compactionPatchYaml()
    assert(/- id: compaction-basic/.test(yaml) && /thresholdRatio: 0\.012/.test(yaml) && /headroomTokens: 0/.test(yaml) && /retainTokens: 2500/.test(yaml) && /maxTokens: 2000/.test(yaml), 'patch yaml')
    const good = `- id: compaction-basic\n  name: '@deepseek-ai/dsh-compaction-basic'\n  config:\n    thresholdRatio: 0.012\n    headroomTokens: 0\n    retainTokens: 2500\n    maxTokens: 2000\n- id: command-compact\n`
    const dflt = `- id: compaction-basic\n  name: '@deepseek-ai/dsh-compaction-basic'\n- id: command-compact\n`
    const wrong = good.replace('retainTokens: 2500', 'retainTokens: 9999')
    assert(dumpHasCompactionPolicy(good) === true, 'tuned dump rejected'); assert(dumpHasCompactionPolicy(dflt) === false, 'default dump accepted'); assert(dumpHasCompactionPolicy(wrong) === false, 'wrong policy accepted'); assert(dumpHasCompactionPolicy('') === false, 'empty dump accepted')
    assert(COMPACTION_THRESHOLD_TOKENS === 12582, `threshold ${COMPACTION_THRESHOLD_TOKENS}`)
    assert(COMPACTION_POLICY.retainTokens < COMPACTION_THRESHOLD_TOKENS && COMPACTION_POLICY.maxTokens > 0, 'retain/maxTokens must satisfy DSH validation')
    const dshDefaultApprox = Math.floor(COMPACTION_POLICY.contextWindow * DSH_DEFAULT_COMPACTION.thresholdRatio)
    assert(COMPACTION_THRESHOLD_TOKENS < dshDefaultApprox / 10, 'lowered threshold must be far below the DSH default')
    return { thresholdTokens: COMPACTION_THRESHOLD_TOKENS, dshDefaultApprox }
  })

  check('credential check is fail-closed when DEEPSEEK_API_KEY is absent (env only)', () => {
    const missing = checkCredentials({}); assert(missing.ok === false && missing.code === 'MISSING_API_KEY', 'empty env must fail closed')
    assert(/DEEPSEEK_API_KEY missing/.test(missing.message) && /--self-test/.test(missing.message), 'missing clear error message')
    assert(checkCredentials({ DEEPSEEK_API_KEY: '' }).ok === false, 'empty key')
    assert(checkCredentials({ DEEPSEEK_API_KEY: 'sk-test-placeholder' }).ok === true, 'present key accepted')
    return { emptyEnv: missing.code }
  })

  check('retry classifier: only transport/timeout failures are transient, never a completed bad answer', () => {
    assert(isTransientProviderFailure({ status: 1, timedOut: false, finalReasonKind: 'error', stderr: 'dsh: TRANSPORT: DeepSeek Messages transport failed' }) === true, 'TRANSPORT error')
    assert(isTransientProviderFailure({ status: 1, timedOut: false, finalReasonKind: null, stderr: 'could not reach https://api.deepseek.com/models' }) === true, 'could not reach')
    assert(isTransientProviderFailure({ status: null, timedOut: true, finalReasonKind: null, stderr: '' }) === true, 'timeout')
    assert(isTransientProviderFailure(undefined) === false, 'undefined')
    assert(isTransientProviderFailure({ status: 0, timedOut: false, finalReasonKind: 'completed', stderr: '' }) === false, 'completed')
    assert(isTransientProviderFailure({ status: 0, timedOut: false, finalReasonKind: 'error', stderr: 'TRANSPORT' }) === false, 'exit 0')
    assert(isTransientProviderFailure({ status: 2, timedOut: false, finalReasonKind: null, stderr: 'ENOENT: bug in harness' }) === false, 'harness bug')
    return null
  })

  const pass = checks.every((c) => c.pass)
  return { generatedAt: new Date().toISOString(), kind: KINDS.selftest, realProvider: false, pass, checks, note: 'Offline self-test only: verifies task definition, seeded corpus generation, external file-only acceptance, pure scoring/usage/compaction/aggregation, compaction policy overlay verification and fail-closed behavior. Contains NO real-provider measurements and must never be used as benchmark data.' }
}

function parseArg(args, n, d) { const i = args.indexOf(n); return i >= 0 && args[i + 1] ? args[i + 1] : d }

// CLI entry as a function returning an exit code (no process.exit), so tests can
// exercise exactly the same code path in-process, even where spawning children
// is blocked by a sandbox.
export async function cli(args, { env = process.env, log = (...a) => console.log(...a), error = (...a) => console.error(...a) } = {}) {
  const selfTestMode = args.includes('--self-test')
  if (selfTestMode) {
    const report = await selfTest()
    const out = path.resolve(REPO_ROOT, parseArg(args, '--self-test-out', `evals/reports/${SELFTEST_REPORT_BASENAME}`))
    if (path.basename(out).toLowerCase() === REAL_REPORT_BASENAME) { error('m4-stage4-longcontext-ab: --self-test-out must not point at the real report path'); return 2 }
    const md = ['# M4 stage-4 long-context A/B self-test (offline, no real provider)', '', `- generated: ${report.generatedAt}`, `- result: ${report.pass ? 'PASS' : 'FAIL'}`, ...report.checks.map((c) => `- [${c.pass ? 'PASS' : 'FAIL'}] ${c.name}${c.pass ? '' : ' — ' + c.detail}`), '', '> ' + report.note, ''].join('\n')
    try { fs.mkdirSync(path.dirname(out), { recursive: true }); fs.writeFileSync(out, JSON.stringify(report, null, 2) + '\n', 'utf8'); fs.writeFileSync(out.replace(/\.json$/i, '.md'), md, 'utf8') } catch (e) { error('m4-stage4-longcontext-ab self-test: failed to write self-test report:', e.message) }
    log(md); return report.pass ? 0 : 1
  }
  const credential = checkCredentials(env)
  if (!credential.ok) { error('m4-stage4-longcontext-ab: ' + credential.message); return 2 }
  const apiKey = env.DEEPSEEK_API_KEY
  const baseUrl = env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com/anthropic'; const model = env.DEEPSEEK_MODEL || null
  const repeats = Math.max(1, Number(parseArg(args, '--repeats', '3')) || 3)
  const timeoutMs = Math.max(10000, Number(parseArg(args, '--timeout', '420000')) || 420000)
  const maxAttempts = Math.max(1, Number(parseArg(args, '--max-attempts', '2')) || 2)
  const outJson = path.resolve(REPO_ROOT, parseArg(args, '--out', `evals/reports/${REAL_REPORT_BASENAME}`)); const outMd = outJson.replace(/\.json$/i, '.md')
  if (path.basename(outJson).toLowerCase() === SELFTEST_REPORT_BASENAME) { error('m4-stage4-longcontext-ab: refusing to write a real-provider report over the self-test report path'); return 2 }
  try {
    const report = await runRealAB({ apiKey, baseUrl, model, reps: repeats, timeoutMs, maxAttempts })
    fs.mkdirSync(path.dirname(outJson), { recursive: true }); fs.writeFileSync(outJson, JSON.stringify(report, null, 2) + '\n', 'utf8')
    const md = renderStage4Markdown(report); fs.writeFileSync(outMd, md, 'utf8'); log(md); return 0
  } catch (err) {
    error('m4-stage4-longcontext-ab failed:', redact(err?.message ?? err, apiKey)); return 1
  }
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === path.resolve(SELF).toLowerCase()
if (invokedDirectly) cli(process.argv.slice(2)).then((code) => { if (code) process.exitCode = code }, (e) => { console.error('m4-stage4-longcontext-ab failed:', e?.message ?? e); process.exitCode = 1 })
