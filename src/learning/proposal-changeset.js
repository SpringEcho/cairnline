// SPDX-License-Identifier: MIT
// ADR-0088: accepted proposals -> PR-ready change-sets in an isolated local
// git repository under outDir. Human-triggered only.
//
// Safety invariants:
//  - `applied` is always false: proposal records are never mutated, no live
//    evals/skills/policy/context directory is read or written.
//  - Never pushes, never fetches/clones, never talks to the network: only
//    local commands (init/add/commit/checkout/branch/format-patch/show/...).
//  - The git repository lives at <outDir>/repo, never inside the Cairnline
//    main repository; an outDir inside any existing git work tree is rejected.
//  - One accepted proposal = one branch `<branchPrefix>/<id>` = one commit on
//    top of the staging base branch `main` (which only carries an initial
//    empty commit and is never modified afterwards).
//  - Idempotent: recorded change-sets are reported `already-created` and are
//    never re-committed or rewritten. Unexpected pre-existing content
//    (branch, patch, pr-body, artifact, dirty worktree) is reported `conflict`
//    and left untouched for a human.
//  - git missing / failing yields structured errors (`status: 'error'`, plus
//    top-level `error` for git being unavailable); a failed creation is
//    rolled back (branch deleted, files created by this run removed).

import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { MATERIALIZE_KINDS, materializeAccepted, renderMaterializedArtifact } from './proposal-materializer.js'

export const CHANGESET_SCHEMA = 'cairnline.proposal-changeset/v1'
export const CHANGESET_STATE_SCHEMA = 'cairnline.proposal-changeset-state/v1'
export const CHANGESET_BASE_BRANCH = 'main'
export const CHANGESET_STATUSES = Object.freeze(['created', 'already-created', 'conflict', 'error', 'unsupported-kind', 'unsafe-id'])

const STATE_SCHEMA = 'cairnline.proposal-changesets-state/v1'
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
const SAFE_BRANCH_PREFIX = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/
const MAX_BUFFER = 32 * 1024 * 1024

const sha256 = (text) => crypto.createHash('sha256').update(text, 'utf8').digest('hex')
const iso = (value) => (Number.isFinite(value) ? new Date(value).toISOString() : null)
const oneLine = (value) => String(value ?? '').replace(/[\r\n]+/g, ' ').trim()
const mdCell = (value) => oneLine(value ?? '').replaceAll('|', '\\|')
const mdCode = (value) => mdCell(value).replaceAll('`', "'")
const pretty = (value) => JSON.stringify(value ?? null, null, 2)

function fence(text, lang = '') {
  const longest = Math.max(0, ...[...String(text).matchAll(/`+/g)].map((m) => m[0].length))
  const marker = '`'.repeat(Math.max(3, longest + 1))
  return `${marker}${lang}\n${text}\n${marker}`
}

function changesetError(code, message) {
  return Object.assign(new Error(message), { code })
}

/**
 * Default git runner: synchronous `git <args>` via spawnSync. No shell, no
 * network commands are ever issued by this module. `args` already includes
 * the `-c` overrides and the binary is `opts.git` (default 'git').
 * @returns {{ok:boolean,status:number|null,stdout:string,stderr:string,error:Error|null}}
 */
export function defaultGitRunner(args, { cwd, env, git = 'git' } = {}) {
  let r
  try {
    r = spawnSync(git, args, { cwd, env, encoding: 'utf8', windowsHide: true, maxBuffer: MAX_BUFFER })
  } catch (error) {
    return { ok: false, status: null, stdout: '', stderr: String(error?.message ?? error), error }
  }
  const stdout = typeof r.stdout === 'string' ? r.stdout : ''
  const stderr = typeof r.stderr === 'string' ? r.stderr : ''
  if (r.error) return { ok: false, status: r.status ?? null, stdout, stderr: stderr || String(r.error.message ?? r.error), error: r.error }
  return { ok: r.status === 0, status: r.status ?? null, stdout, stderr, error: null }
}

function validateBranchPrefix(prefix) {
  const bad = typeof prefix !== 'string' || !SAFE_BRANCH_PREFIX.test(prefix) || prefix.includes('..') || prefix.includes('//') ||
    prefix.endsWith('/') || prefix.endsWith('.') || prefix.endsWith('.lock') || prefix.length > 120 ||
    prefix.split('/').some((seg) => seg === '' || seg.startsWith('.') || seg.startsWith('-') || seg.endsWith('.') || seg.endsWith('.lock') || seg === '@')
  if (bad) throw changesetError('CHANGESET_INVALID_BRANCH_PREFIX', `branchPrefix must be a plain git ref prefix like 'cairnline/proposal' (got ${JSON.stringify(prefix)})`)
  return prefix
}

function isSafeId(id) {
  return typeof id === 'string' && SAFE_ID.test(id) && !id.includes('..') && !id.endsWith('.') && !id.endsWith('.lock')
}

/** Nearest directory containing `.git` at or above `dir` (existing or not), or null. */
function findEnclosingGit(dir) {
  let cur = path.resolve(dir)
  for (;;) {
    if (fs.existsSync(path.join(cur, '.git'))) return cur
    const parent = path.dirname(cur)
    if (parent === cur) return null
    cur = parent
  }
}

function nearestExistingDir(dir) {
  let cur = path.resolve(dir)
  for (;;) {
    if (fs.existsSync(cur)) return cur
    const parent = path.dirname(cur)
    if (parent === cur) return cur
    cur = parent
  }
}

function nonEmptyFile(file) {
  try { return fs.statSync(file).isFile() && fs.statSync(file).size > 0 } catch { return false }
}

/** Remove `dir` and its descendants while they are empty (best effort). */
function pruneEmptyDirs(dir, stopAt) {
  let cur = path.resolve(dir)
  const stop = path.resolve(stopAt)
  while (cur.startsWith(stop + path.sep)) {
    try { fs.rmdirSync(cur) } catch { return }
    cur = path.dirname(cur)
  }
}

/**
 * Render the PR body (markdown) for one staged proposal change-set.
 * Contains proposal id, kind, reviewer, decision, targetVersion, evidence,
 * the file list and an explicit "human-reviewed, not applied (applied=false)"
 * statement. All proposal-derived text is plain-escaped / fenced.
 *
 * @param {object} proposal proposal record
 * @param {{branch:string, baseBranch?:string, base?:string|null, commit?:string|null, files?:string[], fileHashes?:Record<string,string>, patch?:string, prBody?:string, generatedAt?:number|null}} info
 * @returns {string}
 */
export function renderProposalPrBody(proposal, info = {}) {
  const p = proposal ?? {}
  const id = String(p.id ?? '')
  const kind = p.kind ?? null
  const title = oneLine(p.title) || `${kind ?? 'proposal'}: ${id}`
  const evidence = Array.isArray(p.evidence) ? p.evidence : []
  const files = Array.isArray(info.files) ? info.files : []
  const fileHashes = info.fileHashes ?? {}
  const baseBranch = info.baseBranch ?? CHANGESET_BASE_BRANCH
  const reviewNote = oneLine(p.reviewNote ?? '')
  const fileRows = files.length
    ? files.map((f) => `| \`${mdCode(f)}\` | added | \`${mdCode(fileHashes[f] ?? '')}\` |`).join('\n')
    : '| _(none)_ | — | — |'
  const lines = [
    `# Proposal changeset: ${oneLine(id)}`,
    '',
    '> 人工审核产物，未自动生效（applied=false）。',
    '> Human-reviewed staged artifact only — nothing here is auto-applied, pushed, merged or live.',
    '',
    '## Suggested PR',
    '',
    `- Title: \`proposal(${mdCode(id)}): ${mdCode(title).slice(0, 120)}\``,
    `- Head branch: \`${mdCode(info.branch ?? '')}\` → base branch: \`${mdCode(baseBranch)}\``,
    `- Patch: \`${mdCode(info.patch ?? `patches/${id}.patch`)}\``,
    '',
    '## Provenance',
    '',
    '| Field | Value |',
    '| --- | --- |',
    `| Proposal id | ${mdCell(id)} |`,
    `| Kind | ${mdCell(kind ?? '—')} |`,
    `| Category | ${mdCell(p.category ?? '—')} |`,
    `| Title | ${mdCell(title)} |`,
    `| Status | ${mdCell(p.status ?? 'accepted')} |`,
    `| Reviewer | ${mdCell(p.reviewedBy ?? p.reviewer ?? '—')} |`,
    `| Decision | accepted |`,
    `| Target version | ${mdCell(p.targetVersion ?? '—')} |`,
    `| Reviewed at | ${mdCell(iso(p.reviewedAt) ?? '—')} |`,
    `| Staged at | ${mdCell(iso(info.generatedAt) ?? '—')} |`,
    `| Branch | \`${mdCode(info.branch ?? '')}\` |`,
    `| Base commit | \`${mdCode(info.base ?? '—')}\` |`,
    `| Commit | \`${mdCode(info.commit ?? '—')}\` |`,
    `| Applied | false |`,
    '',
    '## Review note',
    '',
    reviewNote ? fence(reviewNote) : '_(none)_',
    '',
    '## Evidence',
    '',
    evidence.length ? fence(pretty(evidence), 'json') : '_(no evidence recorded)_',
    '',
    '## Files',
    '',
    '| Path (relative to repository root) | Change | sha256 |',
    '| --- | --- | --- |',
    fileRows,
    '',
    '## Draft staged for review',
    '',
    fence(pretty(p.draft), 'json'),
    '',
    '## How to apply (manual, human-only)',
    '',
    `1. In your own clone/fork: \`git checkout -b ${mdCode(info.branch ?? '').replace(/[^A-Za-z0-9._/-]/g, '')} ${mdCode(baseBranch).replace(/[^A-Za-z0-9._/-]/g, '')}\``,
    `2. \`git am < ${mdCode(info.patch ?? `patches/${id}.patch`).replace(/[^A-Za-z0-9._/-]/g, '')}\` (or \`git apply\` the same patch).`,
    '3. Push the branch to your fork and open a pull request using this file as the body.',
    '4. A human reviews and merges. Only then can the change become live; this tool never does that for you.',
    '',
    '## Safety notes',
    '',
    '- 人工审核产物，未自动生效 applied=false（human-reviewed artifact, never auto-applied）. Advisory text only; it is not active policy, skill or eval-suite content.',
    '- Materialized in an isolated staging repository (`<outDir>/repo`); the live `evals/`, `skills/`, `policy/`, `context/` directories are untouched.',
    '- The tool never pushes, never merges, never touches the network and never modifies the Cairnline main repository.',
    '',
  ]
  return lines.join('\n')
}

function buildCommitMessage(p) {
  const id = String(p.id ?? '')
  const kind = p.kind ?? 'unknown'
  const val = (v) => oneLine(v ?? '') || '-'
  return [
    `proposal(${id}): stage accepted ${kind} draft`,
    '',
    `Proposal-Id: ${id}`,
    `Kind: ${kind}`,
    `Reviewer: ${val(p.reviewedBy ?? p.reviewer)}`,
    'Decision: accepted',
    `Target-Version: ${val(p.targetVersion)}`,
    'Applied: false',
    '',
    'Human-reviewed staged artifact materialized from an accepted proposal.',
    'Not auto-applied (applied=false). Nothing here is live policy/skill/eval content.',
    '',
  ].join('\n')
}

/**
 * Stage accepted proposals as PR-ready change-sets.
 *
 * @param {object|object[]} proposals ProposalPipeline instance or plain array of records
 * @param {object} [options]
 * @param {string} options.outDir isolated staging root (must not be inside a git work tree)
 * @param {string} [options.branchPrefix='cairnline/proposal'] branch = `${branchPrefix}/${id}`
 * @param {number|(() => number)} [options.now=Date.now] timestamp for generatedAt / commit date
 * @param {{name:string,email:string}} [options.author] commit author & committer
 * @param {typeof defaultGitRunner} [options.runGit] injectable git runner (synchronous)
 * @param {string[]|null} [options.ids=null] optional id filter (only these accepted proposals are staged)
 * @param {string} [options.git='git'] git executable used by the default runner
 * @returns {object} structured result (see ADR-0088); never throws for git failures/conflicts
 */
export function createProposalChangeset(proposals, options = {}) {
  const {
    outDir,
    branchPrefix: rawPrefix = 'cairnline/proposal',
    now = Date.now,
    author: rawAuthor = { name: 'Cairnline', email: 'cairnline@local' },
    runGit = defaultGitRunner,
    ids = null,
    git = 'git',
  } = options ?? {}

  if (typeof outDir !== 'string' || !outDir.trim()) throw changesetError('CHANGESET_INVALID_OUTDIR', 'createProposalChangeset requires outDir (an isolated staging directory)')
  if (typeof runGit !== 'function') throw changesetError('CHANGESET_INVALID_RUNGIT', 'runGit must be a function')
  const root = path.resolve(outDir)
  const rawAt = typeof now === 'function' ? now() : now instanceof Date ? now.getTime() : now
  if (!Number.isFinite(rawAt)) throw changesetError('CHANGESET_INVALID_NOW', 'now must resolve to a finite epoch-millisecond number')
  const runAt = Math.trunc(rawAt)
  const branchPrefix = validateBranchPrefix(String(rawPrefix).replace(/\/+$/, '') || 'cairnline/proposal')
  const author = { name: oneLine(rawAuthor?.name) || 'Cairnline', email: oneLine(rawAuthor?.email) || 'cairnline@local' }

  const records = Array.isArray(proposals) ? proposals : Array.isArray(proposals?.proposals) ? proposals.proposals : null
  if (!records) throw changesetError('CHANGESET_INVALID_PROPOSALS', 'createProposalChangeset requires a ProposalPipeline or an array of proposals')

  const idFilter = ids == null ? null : new Set((Array.isArray(ids) ? ids : [ids]).map(String))
  const skipped = { pending: 0, rejected: 0, other: 0, filtered: 0 }
  const selected = []
  for (const p of records) {
    if (!p || typeof p !== 'object') { skipped.other++; continue }
    if (p.status !== 'accepted') { if (p.status === 'pending_review') skipped.pending++; else if (p.status === 'rejected') skipped.rejected++; else skipped.other++; continue }
    if (idFilter && !idFilter.has(String(p.id ?? ''))) { skipped.filtered++; continue }
    selected.push(p)
  }

  const repoDir = path.join(root, 'repo')
  const artifactsDir = path.join(root, 'artifacts')
  const patchesDir = path.join(root, 'patches')
  const prDir = path.join(root, 'pr')
  const statePath = path.join(root, 'state.json')

  const counts = { created: 0, alreadyCreated: 0, conflict: 0, error: 0, unsupportedKind: 0, unsafeId: 0, skippedPending: skipped.pending, skippedRejected: skipped.rejected, skippedOther: skipped.other, skippedFiltered: skipped.filtered }
  const items = []
  let baseCommit = null
  let topError = null

  const buildResult = () => ({
    schema: CHANGESET_SCHEMA,
    outDir: root,
    repoDir,
    artifactsDir,
    patchesDir,
    branchPrefix,
    baseBranch: CHANGESET_BASE_BRANCH,
    baseCommit,
    generatedAt: runAt,
    items,
    counts,
    skipped: { ...skipped },
    applied: false,
    pushed: false,
    error: topError,
  })

  if (selected.length === 0) return buildResult()

  // Pre-validate ids/kinds before touching anything on disk.
  const work = []
  for (const p of selected) {
    const id = String(p.id ?? '')
    const kind = p.kind ?? null
    const bare = { id, kind, branch: null, commit: null, files: [], patchPath: null, prBodyPath: null, status: null }
    const spec = MATERIALIZE_KINDS[kind]
    if (!spec) {
      counts.unsupportedKind++
      items.push({ ...bare, status: 'unsupported-kind', reason: `unsupported proposal kind: ${kind}` })
      continue
    }
    if (!isSafeId(id)) {
      counts.unsafeId++
      items.push({ ...bare, status: 'unsafe-id', reason: 'proposal id is not a safe identifier' })
      continue
    }
    work.push({ p, id, kind, rel: `${spec.dir}/${id}${spec.ext}`, branch: `${branchPrefix}/${id}` })
  }
  if (work.length === 0) return buildResult()

  // Never stage inside any existing git work tree (e.g. the Cairnline main repo).
  const enclosing = findEnclosingGit(root)
  if (enclosing) {
    throw changesetError('CHANGESET_OUTDIR_IN_GIT_REPO', `outDir ${root} is inside git work tree ${enclosing}; choose an isolated staging directory outside any git repository`)
  }

  // Load the change-set state (records what this staging root created).
  let state
  if (fs.existsSync(statePath)) {
    try {
      state = JSON.parse(fs.readFileSync(statePath, 'utf8'))
      if (!state || typeof state !== 'object' || !state.entries || typeof state.entries !== 'object' || Array.isArray(state.entries)) throw new Error('missing entries object')
    } catch (error) {
      throw changesetError('CHANGESET_STATE_CORRUPT', `cannot read changeset state ${statePath}: ${error.message}`)
    }
  } else {
    state = { schema: STATE_SCHEMA, branchPrefix, baseBranch: CHANGESET_BASE_BRANCH, entries: {} }
  }
  const hasEntry = (id) => Object.hasOwn(state.entries, id)

  const saveState = () => {
    state.schema = STATE_SCHEMA
    state.branchPrefix = branchPrefix
    state.baseBranch = CHANGESET_BASE_BRANCH
    state.updatedAt = runAt
    const tmp = `${statePath}.${process.pid}.${Date.now()}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n', 'utf8')
    fs.renameSync(tmp, statePath)
  }

  const noHooksDir = path.join(repoDir, '.git', 'cairnline-no-hooks')
  const gitEnv = {
    ...process.env,
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
    GIT_AUTHOR_NAME: author.name,
    GIT_AUTHOR_EMAIL: author.email,
    GIT_COMMITTER_NAME: author.name,
    GIT_COMMITTER_EMAIL: author.email,
    GIT_AUTHOR_DATE: `@${Math.floor(runAt / 1000)} +0000`,
    GIT_COMMITTER_DATE: `@${Math.floor(runAt / 1000)} +0000`,
  }
  // Hermetic per-command overrides: no hooks, no signing, no CRLF rewriting,
  // explicit identity (never depends on the user's git config).
  const CONFIG_PREFIX = [
    '-c', 'commit.gpgsign=false', '-c', `core.hooksPath=${noHooksDir}`, '-c', 'core.autocrlf=false', '-c', 'core.safecrlf=false',
    '-c', `user.name=${author.name}`, '-c', `user.email=${author.email}`, '-c', 'init.defaultBranch=main', '-c', 'advice.detachedHead=false',
  ]

  function callGit(args, { cwd = repoDir } = {}) {
    let r
    try {
      r = runGit([...CONFIG_PREFIX, ...args], { cwd, env: gitEnv, git })
    } catch (error) {
      return { ok: false, status: null, stdout: '', stderr: String(error?.message ?? error), error }
    }
    if (!r || typeof r !== 'object') return { ok: false, status: null, stdout: '', stderr: 'git runner returned no result', error: null }
    const ok = r.ok === true || (r.ok === undefined && r.status === 0)
    return { ok, status: r.status ?? null, stdout: String(r.stdout ?? ''), stderr: String(r.stderr ?? (r.error?.message ?? '')), error: r.error ?? null }
  }
  const gitFailure = (step, r) => Object.assign(new Error(`git ${step} failed: ${oneLine(r.stderr || r.stdout) || `exit ${r.status ?? 'unknown'}`}`), { code: 'CHANGESET_GIT_FAILED', step })

  // --- git availability (no writes before this passes) ---------------------
  // version check needs an existing cwd; use the nearest existing ancestor
  const probe = callGit(['--version'], { cwd: nearestExistingDir(root) })
  if (!probe.ok) {
    const message = `git is not available (${oneLine(probe.stderr) || 'spawn failed'})`
    topError = { code: 'CHANGESET_GIT_UNAVAILABLE', message }
    for (const w of work) {
      counts.error++
      items.push({ id: w.id, kind: w.kind, branch: w.branch, commit: null, files: [], patchPath: null, prBodyPath: null, status: 'error', error: { code: 'CHANGESET_GIT_UNAVAILABLE', message }, reason: message })
    }
    return buildResult()
  }

  // --- ensure the isolated staging repo -----------------------------------
  let repoCreatedThisRun = false
  let baseReadyError = null
  try {
    if (!fs.existsSync(path.join(repoDir, '.git'))) {
      if (fs.existsSync(repoDir)) {
        const existing = fs.readdirSync(repoDir)
        if (existing.length > 0) baseReadyError = { code: 'CHANGESET_REPO_INVALID', message: `${repoDir} exists but is not a git repository; refusing to reuse it` }
      }
      if (!baseReadyError) {
        fs.mkdirSync(repoDir, { recursive: true })
        repoCreatedThisRun = true
        const init = callGit(['init', '-q', '-b', CHANGESET_BASE_BRANCH])
        if (!init.ok) baseReadyError = { code: 'CHANGESET_GIT_FAILED', message: `git init failed: ${oneLine(init.stderr) || `exit ${init.status}`}`, step: 'init' }
        else {
          const first = callGit(['commit', '--allow-empty', '-q', '-m', 'chore: initialize Cairnline proposal staging repository'])
          if (!first.ok) baseReadyError = { code: 'CHANGESET_GIT_FAILED', message: `git initial commit failed: ${oneLine(first.stderr) || `exit ${first.status}`}`, step: 'init-commit' }
        }
      }
    }
  } catch (error) {
    baseReadyError = { code: error.code === 'CHANGESET_GIT_FAILED' ? error.code : 'CHANGESET_OUTDIR_UNUSABLE', message: `cannot prepare staging repository ${repoDir}: ${error.message}` }
  }
  if (!baseReadyError) {
    const head = callGit(['rev-parse', '--verify', '--quiet', `refs/heads/${CHANGESET_BASE_BRANCH}`])
    if (!head.ok || !head.stdout.trim()) {
      baseReadyError = { code: 'CHANGESET_BASE_BRANCH_MISSING', message: `staging repository ${repoDir} has no '${CHANGESET_BASE_BRANCH}' base branch${head.stderr ? `: ${oneLine(head.stderr)}` : ''}` }
    } else {
      baseCommit = head.stdout.trim()
    }
  }
  const cleanupFreshRepoIfNothingStaged = () => {
    if (!repoCreatedThisRun || counts.created > 0 || counts.alreadyCreated > 0) return
    try { fs.rmSync(repoDir, { recursive: true, force: true }) } catch { /* best effort */ }
    pruneEmptyDirs(artifactsDir, root)
    pruneEmptyDirs(patchesDir, root)
    pruneEmptyDirs(prDir, root)
    pruneEmptyDirs(root, path.dirname(root))
  }
  if (baseReadyError) {
    topError = baseReadyError
    for (const w of work) {
      counts.error++
      items.push({ id: w.id, kind: w.kind, branch: w.branch, commit: null, files: [], patchPath: null, prBodyPath: null, status: 'error', error: { code: baseReadyError.code, message: baseReadyError.message }, reason: baseReadyError.message })
    }
    cleanupFreshRepoIfNothingStaged()
    return buildResult()
  }

  const setConflict = (item, reason, extra = {}) => {
    item.status = 'conflict'
    item.reason = reason
    item.commit = null
    item.files = []
    Object.assign(item, extra)
    counts.conflict++
  }
  const setError = (item, code, message, extra = {}) => {
    item.status = 'error'
    item.error = { code, message }
    item.reason = message
    Object.assign(item, extra)
    counts.error++
  }

  // --- one proposal at a time ---------------------------------------------
  for (const w of work) {
    const patchAbs = path.join(patchesDir, `${w.id}.patch`)
    const prBodyAbs = path.join(prDir, w.id, 'pr-body.md')
    const artifactAbs = path.join(artifactsDir, w.rel)
    const worktreeAbs = path.join(repoDir, w.rel)
    const item = { id: w.id, kind: w.kind, branch: w.branch, commit: null, files: [], patchPath: patchAbs, prBodyPath: prBodyAbs, artifactPath: artifactAbs, status: null }
    items.push(item)

    // A) recorded change-set: verify everything still matches, else conflict.
    if (hasEntry(w.id)) {
      const entry = state.entries[w.id]
      if (!entry || typeof entry !== 'object' || typeof entry.branch !== 'string' || typeof entry.commit !== 'string' || !entry.fileHashes || typeof entry.fileHashes !== 'object') {
        setConflict(item, 'changeset state entry is malformed; manual repair required')
        continue
      }
      item.branch = entry.branch
      if ((entry.kind != null && entry.kind !== w.kind) || !Object.hasOwn(entry.fileHashes, w.rel)) {
        setConflict(item, 'proposal kind/path no longer matches the recorded change-set; manual restage required')
        continue
      }
      const tip = callGit(['rev-parse', '--verify', '--quiet', `refs/heads/${entry.branch}`])
      if (!tip.ok || !tip.stdout.trim()) { setConflict(item, `recorded branch ${entry.branch} is missing from the staging repository`); continue }
      const tipSha = tip.stdout.trim()
      if (tipSha !== entry.commit) { setConflict(item, `recorded branch ${entry.branch} tip differs from the recorded commit (moved or rewritten)`); item.actualCommit = tipSha; continue }
      const blob = callGit(['show', `${entry.commit}:${w.rel}`])
      if (!blob.ok) { setConflict(item, 'recorded commit does not contain the expected artifact path'); continue }
      if (sha256(blob.stdout) !== entry.fileHashes[w.rel]) { setConflict(item, 'committed artifact content differs from the recorded hash'); continue }
      let expected
      try { expected = renderMaterializedArtifact({ ...w.p, applied: false }, entry.createdAt) } catch (error) { setError(item, error.code ?? 'CHANGESET_RENDER_FAILED', error.message); continue }
      if (blob.stdout !== expected) { setConflict(item, 'proposal record changed since the change-set was created; delete the recorded entry/branch manually to restage'); continue }
      if (fs.existsSync(artifactAbs)) {
        const current = fs.readFileSync(artifactAbs, 'utf8')
        if (sha256(current) !== entry.fileHashes[w.rel]) {
          setConflict(item, 'artifact file under outDir/artifacts was modified after creation', { existingSha256: sha256(current), expectedSha256: entry.fileHashes[w.rel] })
          continue
        }
      } else {
        try { fs.mkdirSync(path.dirname(artifactAbs), { recursive: true }); fs.writeFileSync(artifactAbs, blob.stdout, { encoding: 'utf8' }) } catch { /* mirror heal is best effort */ }
      }
      const headRef = callGit(['symbolic-ref', '--quiet', '--short', 'HEAD'])
      if (headRef.ok && headRef.stdout.trim() === entry.branch) {
        const st = callGit(['status', '--porcelain', '--', w.rel])
        if (!st.ok) { setError(item, 'CHANGESET_GIT_FAILED', `git status failed: ${oneLine(st.stderr)}`); continue }
        if (st.stdout.trim() !== '') { setConflict(item, `working tree on ${entry.branch} has uncommitted modifications to ${w.rel}`); continue }
      }
      if (!nonEmptyFile(patchAbs)) {
        const patch = callGit(['format-patch', '-1', '--stdout', '--no-signature', entry.commit])
        if (!patch.ok || !patch.stdout.trim()) { setError(item, 'CHANGESET_GIT_FAILED', `git format-patch failed: ${oneLine(patch.stderr) || 'empty output'}`); continue }
        try { fs.mkdirSync(path.dirname(patchAbs), { recursive: true }); fs.writeFileSync(patchAbs, patch.stdout, 'utf8') } catch (error) { setError(item, 'CHANGESET_WRITE_FAILED', `cannot restore patch ${patchAbs}: ${error.message}`); continue }
      }
      if (!fs.existsSync(prBodyAbs)) {
        try {
          fs.mkdirSync(path.dirname(prBodyAbs), { recursive: true })
          fs.writeFileSync(prBodyAbs, renderProposalPrBody(w.p, { branch: entry.branch, baseBranch: CHANGESET_BASE_BRANCH, base: entry.base, commit: entry.commit, files: [...entry.files], fileHashes: { ...entry.fileHashes }, patch: entry.patch, generatedAt: entry.createdAt }), 'utf8')
        } catch (error) { setError(item, 'CHANGESET_WRITE_FAILED', `cannot restore pr-body ${prBodyAbs}: ${error.message}`); continue }
      }
      item.commit = entry.commit
      item.files = [...entry.files]
      item.base = entry.base
      item.createdAt = entry.createdAt
      item.status = 'already-created'
      counts.alreadyCreated++
      continue
    }

    // B) unrecorded: never reuse/overwrite anything that already exists.
    const ref = callGit(['show-ref', '--verify', '--quiet', `refs/heads/${w.branch}`])
    if (ref.ok) { setConflict(item, `branch ${w.branch} already exists in the staging repository but is not recorded in state.json`); continue }
    if (ref.status !== 1) { setError(item, 'CHANGESET_GIT_FAILED', `git show-ref failed: ${oneLine(ref.stderr) || `exit ${ref.status}`}`); continue }
    if (fs.existsSync(patchAbs)) { setConflict(item, 'patch file already exists and is not recorded as created by this tool; left untouched'); continue }
    if (fs.existsSync(prBodyAbs)) { setConflict(item, 'pr-body file already exists and is not recorded as created by this tool; left untouched'); continue }
    const headRef = callGit(['symbolic-ref', '--quiet', '--short', 'HEAD'])
    if (!headRef.ok) { setConflict(item, 'staging repository HEAD is detached; manual repair required'); continue }
    if (headRef.stdout.trim() !== CHANGESET_BASE_BRANCH) { setConflict(item, `staging repository HEAD is on ${oneLine(headRef.stdout)}, not ${CHANGESET_BASE_BRANCH}; committing elsewhere could mix change-sets`); continue }
    const st = callGit(['status', '--porcelain'])
    if (!st.ok) { setError(item, 'CHANGESET_GIT_FAILED', `git status failed: ${oneLine(st.stderr) || `exit ${st.status}`}`); continue }
    if (st.stdout.trim() !== '') { setConflict(item, 'staging repository has uncommitted changes; left untouched'); continue }

    // C) materialize into outDir/artifacts (reuses ADR-0085 format); the
    //    caller's proposal records are never mutated (clone, applied forced false).
    const clone = { ...w.p, applied: false }
    delete clone.materialized
    let mat
    try { mat = materializeAccepted([clone], { outDir: artifactsDir, now: runAt }) } catch (error) { setError(item, error.code ?? 'CHANGESET_MATERIALIZE_FAILED', `materialize failed: ${error.message}`); continue }
    const m = mat.items[0]
    if (!m || m.action === 'conflict' || m.action === 'unsupported-kind' || m.action === 'unsafe-id') {
      setConflict(item, 'artifact file under outDir/artifacts already exists with different content', { existingSha256: m?.existingSha256 ?? null, expectedSha256: m?.expectedSha256 ?? null })
      continue
    }
    if ((m.action !== 'materialized' && m.action !== 'present') || !m.sha256) { setError(item, 'CHANGESET_MATERIALIZE_FAILED', `unexpected materializer result: ${m?.action}`); continue }
    const artifactCreatedThisRun = m.action === 'materialized'
    let content
    try { content = fs.readFileSync(artifactAbs, 'utf8') } catch (error) { setError(item, 'CHANGESET_WRITE_FAILED', `cannot read artifact ${artifactAbs}: ${error.message}`); continue }
    if (sha256(content) !== m.sha256) {
      setError(item, 'CHANGESET_ARTIFACT_CHANGED', `artifact ${artifactAbs} changed while staging; retry`)
      if (artifactCreatedThisRun) { try { fs.rmSync(artifactAbs, { force: true }) } catch { /* ignore */ } }
      continue
    }
    if (fs.existsSync(worktreeAbs)) {
      let existing = null
      try { existing = fs.readFileSync(worktreeAbs, 'utf8') } catch { /* treat as differing */ }
      if (existing !== content) {
        setConflict(item, `a different file already exists in the staging worktree at ${w.rel}; left untouched`)
        if (artifactCreatedThisRun) { try { fs.rmSync(artifactAbs, { force: true }) } catch { /* ignore */ } }
        continue
      }
    }

    // D) branch + commit (+ patch, pr-body, state) with rollback on failure.
    const cleanup = { branchCreated: false, auxFiles: [] }
    try {
      const co = callGit(['checkout', '-q', '-b', w.branch, CHANGESET_BASE_BRANCH])
      if (!co.ok) throw gitFailure('checkout -b', co)
      cleanup.branchCreated = true
      fs.mkdirSync(path.dirname(worktreeAbs), { recursive: true })
      if (!fs.existsSync(worktreeAbs)) fs.writeFileSync(worktreeAbs, content, 'utf8')
      const add = callGit(['add', '--', w.rel])
      if (!add.ok) throw gitFailure('add', add)
      const commit = callGit(['commit', '-q', '-m', buildCommitMessage(w.p), '--', w.rel])
      if (!commit.ok) throw gitFailure('commit', commit)
      const sha = callGit(['rev-parse', 'HEAD'])
      if (!sha.ok || !sha.stdout.trim()) throw gitFailure('rev-parse', sha)
      const commitSha = sha.stdout.trim()
      const back = callGit(['checkout', '-q', CHANGESET_BASE_BRANCH])
      if (!back.ok) throw gitFailure('checkout base', back)
      const patch = callGit(['format-patch', '-1', '--stdout', '--no-signature', commitSha])
      if (!patch.ok || !patch.stdout.trim()) throw gitFailure('format-patch', patch)
      fs.mkdirSync(patchesDir, { recursive: true })
      fs.writeFileSync(patchAbs, patch.stdout, { encoding: 'utf8', flag: 'wx' })
      cleanup.auxFiles.push(patchAbs)
      const entry = {
        id: w.id, kind: w.kind, branch: w.branch, baseBranch: CHANGESET_BASE_BRANCH, base: baseCommit, commit: commitSha,
        files: [w.rel], fileHashes: { [w.rel]: m.sha256 },
        artifact: `artifacts/${w.rel}`, patch: `patches/${w.id}.patch`, prBody: `pr/${w.id}/pr-body.md`,
        createdAt: runAt,
      }
      const body = renderProposalPrBody(w.p, { branch: entry.branch, baseBranch: CHANGESET_BASE_BRANCH, base: entry.base, commit: commitSha, files: entry.files, fileHashes: entry.fileHashes, patch: entry.patch, generatedAt: runAt })
      fs.mkdirSync(path.dirname(prBodyAbs), { recursive: true })
      fs.writeFileSync(prBodyAbs, body, { encoding: 'utf8', flag: 'wx' })
      cleanup.auxFiles.push(prBodyAbs)
      state.entries[w.id] = entry
      saveState()
      item.commit = commitSha
      item.files = [w.rel]
      item.base = baseCommit
      item.createdAt = runAt
      item.status = 'created'
      counts.created++
    } catch (error) {
      // Roll back: back to base, drop the branch, delete only files we wrote.
      if (cleanup.branchCreated) {
        try { callGit(['checkout', '-q', '-f', CHANGESET_BASE_BRANCH]) } catch { /* best effort */ }
        try { callGit(['branch', '-D', w.branch]) } catch { /* best effort */ }
      }
      for (const f of cleanup.auxFiles.reverse()) { try { fs.rmSync(f, { force: true }) } catch { /* ignore */ } }
      if (artifactCreatedThisRun) {
        try { fs.rmSync(artifactAbs, { force: true }) } catch { /* ignore */ }
        pruneEmptyDirs(path.dirname(artifactAbs), artifactsDir)
      }
      const code = error.code === 'CHANGESET_GIT_FAILED' || String(error.code ?? '').startsWith('CHANGESET_') ? error.code : 'CHANGESET_GIT_FAILED'
      setError(item, code, oneLine(error.message) || 'changeset creation failed')
    }
  }

  cleanupFreshRepoIfNothingStaged()
  // Remove leftover empty artifact dirs from rolled-back items (best effort).
  pruneEmptyDirs(artifactsDir, root)
  return buildResult()
}
