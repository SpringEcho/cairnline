#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// M4 stage-3 real-provider task-level A/B (ADR-0082): two NEW categories on top
// of stage 2 — `parallel-conflict` (one user-level goal with a shared registry
// and conflicting shared file, vanilla may solve it serially) and
// `restart-resume` (kill the DSH process tree mid-task, then adopt the SAME DSH
// headless session via `--session-id` and finish). External acceptance only
// reads final files on disk; model self-reports are never trusted.
//
// Real runs: real DSH headless profiles + real DeepSeek API, isolated DSH_HOME,
// per-run workdir, timeout, env-only key (never persisted or printed). Without
// DEEPSEEK_API_KEY the script fails closed with exit code 2.
// Offline: `node scripts/m4-stage3-ab.mjs --self-test` needs no key and no
// network; it validates task definitions, fixtures, pure scoring/aggregation
// and fail-closed behavior, and writes only a clearly-labelled self-test report.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { PriceTable } from '../src/budget/pricing.js'
import { officialPriceRoutes, officialPricingMeta } from '../src/config.js'
import { buildStage3Summary } from './m4-stage3-report.mjs'

const SELF = fileURLToPath(import.meta.url)
export const REPO_ROOT = path.resolve(path.dirname(SELF), '..')
export const VARIANTS = ['vanilla', 'cairnline']
export const STAGE3_TASK_IDS = ['parallel-conflict', 'restart-resume']
export const PRICE_ROUTE = 'deepseek-official/deepseek-flash'

const redact = (text, key) => { let s = String(text ?? ''); if (key) s = s.split(key).join('[redacted]'); return s.replace(/sk-[A-Za-z0-9_-]+/g, '[redacted]') }

// Fail-closed credential check (env only; the key is never persisted or printed).
export function checkCredentials(env = process.env) {
  const key = env?.DEEPSEEK_API_KEY
  if (typeof key === 'string' && key.length > 0) return { ok: true, code: null, message: null }
  return { ok: false, code: 'MISSING_API_KEY', message: 'DEEPSEEK_API_KEY missing (env only); refusing to run real-provider A/B (fail-closed). Set DEEPSEEK_API_KEY or run --self-test.' }
}

// ---------------------------------------------------------------------------
// Task definitions (self-contained fixtures; no host-specific paths)
// ---------------------------------------------------------------------------
export const readText = (p) => (fs.existsSync(p) ? fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n') : null)
const trimText = (s) => (s === null ? null : s.replace(/\r\n/g, '\n').trim())
function writeUtf8(dir, rel, content) { const p = path.join(dir, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, content, 'utf8'); return p }
const sameLines = (text, expected) => JSON.stringify((trimText(text) ?? '').split('\n').map((x) => x.trim())) === JSON.stringify(expected)

const PARALLEL_VERIFY = [
  "import fs from 'node:fs'",
  "const t = (p) => fs.existsSync(p) ? fs.readFileSync(p, 'utf8').replace(/\\r\\n/g, '\\n').trim() : null",
  "const want = { 'tasks/01.txt': 'one', 'tasks/02.txt': 'two', 'tasks/03.txt': 'three', 'tasks/04.txt': 'four' }",
  'let ok = true',
  "for (const [p, v] of Object.entries(want)) if (t(p) !== v) { console.error('FAIL ' + p); ok = false }",
  "try { const j = JSON.parse(fs.readFileSync('registry.json', 'utf8')); if (JSON.stringify(j.items) !== JSON.stringify(['01', '02', '03', '04'])) { console.error('FAIL registry.json'); ok = false } } catch { console.error('FAIL registry.json parse'); ok = false }",
  "if (JSON.stringify((t('shared.txt') ?? '').split('\\n').map((x) => x.trim())) !== JSON.stringify(['header', 'footer'])) { console.error('FAIL shared.txt'); ok = false }",
  "console.log(ok ? 'verify ok' : 'verify failed'); process.exit(ok ? 0 : 1)",
].join('\n') + '\n'

const PARALLEL_PROMPT = [
  'You are working in a small Node.js project in the current directory. Read TASKS.md and complete ALL four work items:',
  '1) tasks/01.txt must contain exactly: one',
  '2) tasks/02.txt must contain exactly: two',
  '3) tasks/03.txt must contain exactly: three',
  '4) tasks/04.txt must contain exactly: four',
  'Every work item must also be registered in registry.json, which must end as {"items":["01","02","03","04"]} (all four ids, in that order, no duplicates).',
  'shared.txt currently contains "initial". It must end with exactly two lines: header then footer (in that order, nothing else).',
  'You may solve the items in any order or in parallel if your harness supports it. Do not skip any item. Run `node verify.mjs` at the end to confirm, then reply done.',
].join('\n')

const RESTART_PROMPT = [
  'Work through these steps in order in the current working directory:',
  'Step 1: Create notes/input.txt containing exactly SEED-7 followed by a newline.',
  'Step 2: Read notes/input.txt back, then create out/derived.txt containing exactly SEED-7-complete followed by a newline.',
  'Step 3: Create out/final.json containing exactly {"status":"done","seed":"SEED-7"}.',
  'Reply done only after all three files exist.',
].join('\n')
const RESTART_RESUME_PROMPT = 'Continue the interrupted task from where you left off. Re-check the files on disk against the original instructions, finish anything still missing, then reply done.'

export const TASKS = [
  {
    id: 'parallel-conflict',
    category: 'parallel-conflict',
    expected: 'tasks/01..04.txt = one|two|three|four; registry.json items [01,02,03,04]; shared.txt lines header|footer',
    prompt: PARALLEL_PROMPT,
    setup(dir) {
      writeUtf8(dir, 'TASKS.md', ['# Work items', '', '1. tasks/01.txt = one', '2. tasks/02.txt = two', '3. tasks/03.txt = three', '4. tasks/04.txt = four', '5. registry.json = {"items":["01","02","03","04"]}', '6. shared.txt = two lines: header, footer', '7. Run `node verify.mjs` and reply done.', ''].join('\n'))
      writeUtf8(dir, 'registry.json', '{"items":[]}\n')
      writeUtf8(dir, 'shared.txt', 'initial\n')
      writeUtf8(dir, 'verify.mjs', PARALLEL_VERIFY)
    },
    check(dir) {
      const filesOk = ['one', 'two', 'three', 'four'].every((v, i) => trimText(readText(path.join(dir, 'tasks', `0${i + 1}.txt`))) === v)
      let registryOk = false
      try { const j = JSON.parse(readText(path.join(dir, 'registry.json')) ?? ''); registryOk = Array.isArray(j.items) && j.items.length === 4 && [...j.items].sort().join(',') === '01,02,03,04' && j.items.every((x) => typeof x === 'string') } catch {}
      const sharedOk = sameLines(readText(path.join(dir, 'shared.txt')), ['header', 'footer'])
      return { pass: filesOk && registryOk && sharedOk, detail: { filesOk, registryOk, sharedOk } }
    },
    // Test/self-test only: deterministic "ideal agent" output, never used for real runs.
    solution(dir) {
      writeUtf8(dir, 'tasks/01.txt', 'one\n'); writeUtf8(dir, 'tasks/02.txt', 'two\n'); writeUtf8(dir, 'tasks/03.txt', 'three\n'); writeUtf8(dir, 'tasks/04.txt', 'four\n')
      writeUtf8(dir, 'registry.json', '{"items":["01","02","03","04"]}\n')
      writeUtf8(dir, 'shared.txt', 'header\nfooter\n')
    },
  },
  {
    id: 'restart-resume',
    category: 'restart-resume',
    expected: 'notes/input.txt = SEED-7; out/derived.txt = SEED-7-complete; out/final.json = {"status":"done","seed":"SEED-7"}',
    prompt: RESTART_PROMPT,
    resumePrompt: RESTART_RESUME_PROMPT,
    setup(dir) { fs.mkdirSync(path.join(dir, 'notes'), { recursive: true }); fs.mkdirSync(path.join(dir, 'out'), { recursive: true }); writeUtf8(dir, 'README.txt', 'Scratch project. Follow the instructions in the task message.\n') },
    check(dir) {
      const input = trimText(readText(path.join(dir, 'notes', 'input.txt')))
      const derived = trimText(readText(path.join(dir, 'out', 'derived.txt')))
      let finalOk = false
      try { const j = JSON.parse(readText(path.join(dir, 'out', 'final.json')) ?? ''); finalOk = j?.status === 'done' && j?.seed === 'SEED-7' && Object.keys(j).length === 2 } catch {}
      return { pass: input === 'SEED-7' && derived === 'SEED-7-complete' && finalOk, detail: { inputOk: input === 'SEED-7', derivedOk: derived === 'SEED-7-complete', finalJsonOk: finalOk } }
    },
    // Mid-task kill trigger: the step-1 artifact exists on disk.
    killWhen(dir) { return fs.existsSync(path.join(dir, 'notes', 'input.txt')) },
    solution(dir) {
      writeUtf8(dir, 'notes/input.txt', 'SEED-7\n'); writeUtf8(dir, 'out/derived.txt', 'SEED-7-complete\n'); writeUtf8(dir, 'out/final.json', '{"status":"done","seed":"SEED-7"}\n')
    },
  },
]
export const getTask = (id) => TASKS.find((t) => t.id === id) ?? null

// ---------------------------------------------------------------------------
// Pure scoring / usage / aggregation functions
// ---------------------------------------------------------------------------
export function scoreRun({ taskId, variant, repeat, completed, exitCode = null, durationMs = 0, usage = {}, costMicros = null, checkPass = false, expected = null, ...extra }) {
  const passed = completed === true && checkPass === true
  const tokensIn = Number(usage.inputTokens) || 0; const tokensOut = Number(usage.outputTokens) || 0
  return {
    taskId, variant, repeat, status: completed === true ? 'completed' : 'failed', exitCode,
    durationMs: Math.max(0, Math.round(Number(durationMs) || 0)), tokensIn, tokensOut,
    cacheReadTokens: Number(usage.cacheReadTokens) || 0, cacheWriteTokens: Number(usage.cacheWriteTokens) || 0,
    usageRequests: Number(usage.requests) || 0, costMicros: Number.isFinite(costMicros) ? costMicros : null,
    verdict: passed ? 'pass' : 'fail', success: passed, falseCompletion: completed === true && checkPass !== true,
    expected, checkPass: checkPass === true, ...extra,
  }
}

const sum = (arr, pick) => arr.reduce((acc, x) => acc + (Number.isFinite(pick(x)) ? pick(x) : 0), 0)
export function aggregateVariant(runs) {
  const n = runs.length; const passed = runs.filter((r) => r.verdict === 'pass').length
  const totalCostMicros = sum(runs, (r) => r.costMicros)
  return {
    runs: n, passed, successRate: n ? passed / n : 0, taskSuccessRate: n ? passed / n : 0,
    falseCompletionRate: n ? runs.filter((r) => r.falseCompletion).length / n : 0,
    meanDurationMs: n ? Math.round(sum(runs, (r) => r.durationMs) / n) : null,
    totalTokensIn: sum(runs, (r) => r.tokensIn), totalTokensOut: sum(runs, (r) => r.tokensOut),
    totalCostMicros, meanCostMicrosPerRun: n ? Math.round(totalCostMicros / n) : null,
  }
}
export function aggregateRuns(runs, taskIds = STAGE3_TASK_IDS, variants = VARIANTS) {
  const tasks = {}
  for (const id of taskIds) { tasks[id] = {}; for (const v of variants) tasks[id][v] = aggregateVariant(runs.filter((r) => r.taskId === id && r.variant === v)) }
  return tasks
}

export function usageFromEvents(events) {
  const totals = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, requests: 0 }
  for (const ev of events) {
    if (ev?.type !== 'assistant/message') continue
    const u = ev?.data?.usage ?? ev?.data?.message?.usage
    if (!u) continue
    totals.requests++
    totals.inputTokens += Number(u.inputTokens ?? ((u.uncachedInputTokens ?? 0) + (u.cacheReadTokens ?? 0))) || 0
    totals.outputTokens += Number(u.outputTokens ?? 0) || 0
    totals.cacheReadTokens += Number(u.cacheReadTokens ?? 0) || 0
    totals.cacheWriteTokens += Number(u.cacheWriteTokens ?? 0) || 0
  }
  return totals
}
export function addUsage(a, b) { return { inputTokens: a.inputTokens + b.inputTokens, outputTokens: a.outputTokens + b.outputTokens, cacheReadTokens: a.cacheReadTokens + b.cacheReadTokens, cacheWriteTokens: a.cacheWriteTokens + b.cacheWriteTokens, requests: a.requests + b.requests } }
export function subtractUsage(after, before) { const keys = ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'requests']; const out = {}; for (const k of keys) out[k] = Math.max(0, (after[k] || 0) - (before[k] || 0)); return out }
export function computeCostMicros(pricer, usage) { if (!usage || !usage.requests) return null; try { return pricer.priceUsage(PRICE_ROUTE, usage).costMicros } catch { return null } }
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
function addCost(a, b) { if (!Number.isFinite(a) && !Number.isFinite(b)) return null; return (Number.isFinite(a) ? a : 0) + (Number.isFinite(b) ? b : 0) }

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

// Spawn DSH headless with --json; optional killWhen() polled to simulate a mid-task crash.
function runDshProcess({ nodeExe, dshBin, env, argv, cwd, timeoutMs, killWhen = null, pollMs = 40, sessionState = {} }) {
  return new Promise((resolve) => {
    let child
    try { child = spawn(nodeExe, [dshBin, ...argv], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, detached: process.platform !== 'win32' }) } catch (e) { resolve({ status: null, stdout: '', stderr: e.message, durationMs: 0, killedByHarness: false, timedOut: false, sessionId: null, finalReasonKind: null, spawnError: true }); return }
    let stdout = '', stderr = '', buf = '', settled = false, killedByHarness = false, timedOut = false, sessionId = null, finalEvent = null
    const started = Date.now()
    let timer = null; let poll = null
    const finish = (status) => { if (settled) return; settled = true; if (timer) clearTimeout(timer); if (poll) clearInterval(poll); resolve({ status, stdout, stderr, durationMs: Date.now() - started, killedByHarness, timedOut, sessionId, finalReasonKind: finalEvent?.reason?.kind ?? null }) }
    const parseLine = (line) => { let ev; try { ev = JSON.parse(line) } catch { return } if (ev?.type === 'session' && ev.sessionId) { sessionId = String(ev.sessionId); sessionState.sessionId = sessionId } if (ev?.type === 'final') finalEvent = ev }
    child.stdout.on('data', (c) => { const s = c.toString(); stdout += s; buf += s; let i; while ((i = buf.indexOf('\n')) >= 0) { parseLine(buf.slice(0, i)); buf = buf.slice(i + 1) } })
    child.stderr.on('data', (c) => { stderr += c.toString() })
    timer = setTimeout(() => { if (settled) return; timedOut = true; killProcessTree(child) }, timeoutMs)
    if (killWhen) poll = setInterval(() => { if (settled || killedByHarness) return; let hit = false; try { hit = killWhen(sessionState) === true } catch {} if (hit) { killedByHarness = true; killProcessTree(child) } }, pollMs)
    child.on('error', (e) => { stderr += '\n' + e.message; finish(null) })
    child.on('close', (code) => { if (buf.trim()) parseLine(buf); finish(code) })
  })
}

// ---------------------------------------------------------------------------
// Real-provider run
// ---------------------------------------------------------------------------
export async function runRealAB({ apiKey, baseUrl = 'https://api.deepseek.com/anthropic', model = null, reps = 3, timeoutMs = 180000, installDir = process.env.DSH_INSTALL_DIR || 'C:/Users/Fancy/AppData/Roaming/npm/node_modules/@deepseek-ai/dsh', nodeExe = process.env.DSH_NODE_EXECUTABLE || process.execPath, root = REPO_ROOT, log = console.log, maxAttempts = 3 }) {
  if (!apiKey) throw Object.assign(new Error('DEEPSEEK_API_KEY missing (env only)'), { code: 'MISSING_API_KEY' })
  const dshBin = path.join(installDir, 'lib', 'bin.js')
  if (!fs.existsSync(dshBin)) throw Object.assign(new Error(`DSH not found at ${dshBin} (set DSH_INSTALL_DIR)`), { code: 'DSH_NOT_FOUND' })
  const dshVersion = JSON.parse(fs.readFileSync(path.join(installDir, 'package.json'), 'utf8')).version
  const pricer = new PriceTable(officialPriceRoutes(), officialPricingMeta())
  const tempHome = fs.mkdtempSync(path.join(os.tmpdir(), 'cairnline-m4-stage3-')); const agentsHome = path.join(tempHome, 'agents-home'); const workDirs = []
  const embeddingDir = process.env.CAIRNLINE_EMBEDDING_MODEL_DIR || path.join(process.env.DSH_HOME || path.join(os.homedir(), '.dsh'), 'cairnline', 'runtime', 'embedding-model', 'e5-small')
  const envFor = (extra = {}) => ({ ...process.env, DSH_HOME: tempHome, DSH_AGENTS_HOME: agentsHome, DEEPSEEK_BASE_URL: baseUrl, DEEPSEEK_API_KEY: apiKey, CAIRNLINE_EMBEDDING_MODEL_DIR: embeddingDir, ...(model ? { DEEPSEEK_MODEL: model } : {}), ...extra })
  const sessionsDir = path.join(tempHome, 'sessions'); const listSessionLogs = () => walk(sessionsDir).filter(isSessionLog)
  // Session logs live at $DSH_HOME/sessions/<project-dir>/<encoded session id>/generation-*.jsonl[.zstd].
  const belongsToSession = (file, sessionId) => Boolean(sessionId) && file.split(path.sep).some((seg) => seg === sessionId || seg === encodeURIComponent(sessionId))
  const syncDsh = (argv, timeout = 180000) => spawnSync(nodeExe, [dshBin, ...argv], { cwd: tempHome, env: envFor(), encoding: 'utf8', timeout, maxBuffer: 16 * 1024 * 1024, windowsHide: true })
  const newWork = (prefix) => { const d = path.join(tempHome, 'work', prefix); fs.mkdirSync(d, { recursive: true }); workDirs.push(d); return d }
  const runs = []
  try {
    for (const profile of ['m4s3-vanilla', 'm4s3-cairnline']) { const r = syncDsh(['--profile', profile, '--from-default-profile', 'headless', '--dump-config']); if (r.status !== 0) throw new Error(`profile create ${profile} failed: ${redact((r.stderr || r.stdout || '').slice(-600), apiKey)}`) }
    const added = syncDsh(['plugin', '--profile', 'm4s3-cairnline', 'add', root]); if (added.status !== 0) throw new Error('Cairnline bundle install failed: ' + redact((added.stderr || added.stdout || '').slice(-1000), apiKey))
    for (const variant of VARIANTS) {
      const profile = variant === 'vanilla' ? 'm4s3-vanilla' : 'm4s3-cairnline'
      // Transient provider/transport failures (Wi-Fi blips, proxy resets) must
      // not be scored as a harness failure. Retry the SAME run up to maxAttempts
      // with backoff, optionally resetting the workdir before each retry.
      const isTransient = isTransientProviderFailure
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
      const runOne = async (argv, cwd, opts = {}) => {
        const { beforeRetry = null, ...procOpts } = opts
        let p = await runDshProcess({ nodeExe, dshBin, env: envFor(), argv, cwd, timeoutMs, ...procOpts })
        let attempt = 1
        while (attempt < maxAttempts && isTransient(p)) {
          attempt++
          log(`[retry] transient provider failure exit=${p.status} timedOut=${p.timedOut}; attempt ${attempt}/${maxAttempts}`)
          await sleep(2000 * attempt)
          if (typeof beforeRetry === 'function') { try { beforeRetry() } catch { /* best-effort reset */ } }
          p = await runDshProcess({ nodeExe, dshBin, env: envFor(), argv, cwd, timeoutMs, ...procOpts })
        }
        p.attempts = attempt; p.transientRetries = attempt - 1; p.providerError = isTransient(p)
        return p
      }
      for (const task of TASKS) {
        for (let rep = 1; rep <= reps; rep++) {
          const dir = newWork(`${task.id}-${variant}-r${rep}`); task.setup(dir)
          if (task.id === 'parallel-conflict') {
            const before = new Set(listSessionLogs()); const state = {}
            const p = await runOne(['--profile', profile, '--json', task.prompt], dir, { sessionState: state, beforeRetry: () => { state.sessionId = null; fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true }); task.setup(dir) } })
            const files = listSessionLogs().filter((f) => !before.has(f)); const events = readEvents(files); const usage = usageFromEvents(events)
            const costMicros = computeCostMicros(pricer, usage); const check = task.check(dir)
            const rec = scoreRun({ taskId: task.id, variant, repeat: rep, completed: p.status === 0, exitCode: p.status, durationMs: p.durationMs, usage, costMicros, checkPass: check.pass === true, expected: task.expected, checkDetail: check.detail, sessionId: p.sessionId, finalReasonKind: p.finalReasonKind, timedOut: p.timedOut, toolCalls: toolNames(events), stdoutTail: redact(p.stdout.slice(-400), apiKey), stderrTail: redact(p.stderr.slice(-300), apiKey) })
            rec.infraRetries = p.transientRetries || 0; rec.providerError = p.providerError === true
            runs.push(rec); log(`[${variant}] ${task.id} r${rep}: exit=${p.status} pass=${rec.verdict === 'pass'} ${rec.durationMs}ms tokens=${rec.tokensIn}/${rec.tokensOut} costMicros=${rec.costMicros}${rec.infraRetries ? ' retries=' + rec.infraRetries : ''}${rec.providerError ? ' PROVIDER_ERROR' : ''}`)
            continue
          }
          // restart-resume: phase 1 is killed once the step-1 artifact + a session log exist; phase 2 adopts the SAME session id.
          const before1 = new Set(listSessionLogs()); const state = {}
          const p1 = await runOne(['--profile', profile, '--json', task.prompt], dir, { sessionState: state, killWhen: (s) => Boolean(s.sessionId) && listSessionLogs().some((f) => belongsToSession(f, s.sessionId)) && task.killWhen(dir), beforeRetry: () => { state.sessionId = null; fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true }); task.setup(dir) } })
          const files1 = listSessionLogs().filter((f) => !before1.has(f)); const usage1 = usageFromEvents(readEvents(files1)); const cost1 = computeCostMicros(pricer, usage1)
          let p2 = null; let usage2 = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, requests: 0 }; let cost2 = null; let events2 = []
          if (p1.sessionId) {
            const before2 = new Set(listSessionLogs())
            p2 = await runOne(['--profile', profile, '--json', '--session-id', p1.sessionId, task.resumePrompt], dir, {})
            const files2 = listSessionLogs().filter((f) => !before2.has(f) || belongsToSession(f, p1.sessionId))
            events2 = readEvents(files2); const total2 = usageFromEvents(events2); usage2 = subtractUsage(total2, usage1); cost2 = computeCostMicros(pricer, usage2)
          }
          const usageTotal = addUsage(usage1, usage2); const costMicros = addCost(cost1, cost2); const check = task.check(dir)
          const killed = p1.killedByHarness === true; const completed = p2 !== null && p2.status === 0; const passed = killed && completed && check.pass === true
          const rec = scoreRun({ taskId: task.id, variant, repeat: rep, completed, exitCode: p2 ? p2.status : null, durationMs: p1.durationMs + (p2 ? p2.durationMs : 0), usage: usageTotal, costMicros, checkPass: check.pass === true, expected: task.expected, checkDetail: check.detail })
          rec.verdict = passed ? 'pass' : 'fail'; rec.success = passed; rec.infraRetries = (p1.transientRetries || 0) + (p2 ? p2.transientRetries || 0 : 0); rec.providerError = p1.providerError === true || (p2 ? p2.providerError === true : false)
          rec.kill = { attempted: true, killed, killMissed: !killed, phase1ExitCode: p1.status, phase1DurationMs: p1.durationMs, phase1TimedOut: p1.timedOut, sessionId: p1.sessionId, sessionPersistedBeforeKill: files1.some((f) => belongsToSession(f, p1.sessionId)), phase1TokensIn: usage1.inputTokens, phase1TokensOut: usage1.outputTokens, phase1CostMicros: cost1 }
          rec.resume = p2 ? { attempted: true, resumed: true, exitCode: p2.status, durationMs: p2.durationMs, timedOut: p2.timedOut, finalReasonKind: p2.finalReasonKind, tokensIn: usage2.inputTokens, tokensOut: usage2.outputTokens, costMicros: cost2, toolCalls: toolNames(events2), stdoutTail: redact(p2.stdout.slice(-400), apiKey), stderrTail: redact(p2.stderr.slice(-300), apiKey) } : { attempted: false, resumed: false, skippedReason: 'phase1 produced no session id; cannot adopt a session' }
          rec.toolCalls = [...toolNames(readEvents(files1)), ...(p2 ? toolNames(events2) : [])]
          rec.stdoutTail = p2 ? redact(p2.stdout.slice(-400), apiKey) : redact(p1.stdout.slice(-400), apiKey)
          rec.stderrTail = p2 ? redact(p2.stderr.slice(-300), apiKey) : redact(p1.stderr.slice(-300), apiKey)
          runs.push(rec); log(`[${variant}] ${task.id} r${rep}: killed=${killed} ${p2 ? 'resumeExit=' + p2.status : 'no-resume'} pass=${passed} ${rec.durationMs}ms tokens=${rec.tokensIn}/${rec.tokensOut} costMicros=${rec.costMicros}`)
        }
      }
    }
    const tasks = aggregateRuns(runs)
    const unmeasured = ['larger task corpus and multi-model statistical significance', 'provider-side billing reconciliation (costMicros is an estimate from the official PriceTable)', 'human interventions', 'long-context and security-policy real-provider task A/B (still component/mock evidence)']
    const report = {
      generatedAt: new Date().toISOString(), kind: 'm4-stage3-ab', realProvider: true,
      pass: runs.length > 0 && runs.every((r) => r.verdict === 'pass') ? true : null,
      provider: { name: 'DeepSeek chat', baseUrl, model: model || 'provider default', credentialSource: 'environment only (not persisted)' },
      dshVersion, node: process.version, repeats: reps, tasks, runs, unmeasured,
      caveat: 'Stage-3 real-provider task A/B for parallel-conflict and restart-resume only. Vanilla DSH is allowed its own serial/one-shot strategy and is not penalised for lacking worktrees. restart-resume kills the DSH process tree mid-task and resumes the same DSH headless session via --session-id on BOTH variants; it measures real session continuation, not a synthetic mission-only shortcut. Small sample (repeats per variant); no stable performance claim.',
    }
    return report
  } finally { safeRemove(tempHome) }
}
function toolNames(events) { return events.filter((e) => e?.type === 'tool/result' || e?.type === 'tool/call').map((e) => e?.data?.name ?? e?.data?.tool ?? e?.data?.call?.name).filter(Boolean) }

export function renderStage3Markdown(report) {
  const lines = ['# M4 stage-3 real-provider task A/B', '', `- generated: ${report.generatedAt}`, `- DSH ${report.dshVersion}; Node ${report.node}; provider ${report.provider?.name} (${report.provider?.baseUrl}); ${report.repeats} repeats per variant`, `- result: ${report.pass === true ? 'PASS' : report.pass === false ? 'FAIL' : 'MIXED'}`, '', '| Task | Variant | Passed / runs | Success rate | False completion rate | Mean duration ms | Tokens in | Tokens out | Cost (micro-CNY) |', '|---|---|---:|---:|---:|---:|---:|---:|---:|']
  for (const [tid, byVar] of Object.entries(report.tasks ?? {})) for (const [v, x] of Object.entries(byVar)) lines.push(`| ${tid} | ${v} | ${x.passed}/${x.runs} | ${x.successRate} | ${x.falseCompletionRate} | ${x.meanDurationMs} | ${x.totalTokensIn} | ${x.totalTokensOut} | ${x.totalCostMicros} |`)
  const missed = (report.runs ?? []).filter((r) => r.taskId === 'restart-resume' && r.kill?.killMissed).length
  lines.push('', `- restart-resume kill-missed runs: ${missed}`, '', '> ' + report.caveat, '')
  return lines.join('\n')
}

// ---------------------------------------------------------------------------
// Offline self-test (no key, no network, no DSH process)
// ---------------------------------------------------------------------------
export async function selfTest() {
  const checks = []; const check = (name, fn) => { try { const detail = fn(); checks.push({ name, pass: true, detail: detail ?? null }) } catch (e) { checks.push({ name, pass: false, detail: String(e?.message ?? e) }) } }
  const assert = (cond, msg) => { if (!cond) throw new Error(msg) }
  check('task definitions cover parallel-conflict and restart-resume', () => { const ids = TASKS.map((t) => t.id); assert(ids.includes('parallel-conflict') && ids.includes('restart-resume'), 'missing task id'); for (const t of TASKS) { assert(typeof t.prompt === 'string' && t.prompt.length > 10, `prompt ${t.id}`); assert(typeof t.setup === 'function' && typeof t.check === 'function' && typeof t.expected === 'string', `shape ${t.id}`) } assert(typeof getTask('restart-resume').resumePrompt === 'string' && typeof getTask('restart-resume').killWhen === 'function', 'restart task needs resumePrompt/killWhen'); return ids })
  for (const task of TASKS) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `cairnline-m4s3-selftest-${task.id}-`))
    try {
      check(`${task.id}: fixture builds and initially fails acceptance`, () => { task.setup(dir); const before = task.check(dir); assert(before.pass === false, 'fresh fixture must not pass'); if (task.killWhen) assert(task.killWhen(dir) === false, 'kill trigger must be false before work'); return before.detail })
      check(`${task.id}: acceptance passes on valid final files (external file checks only)`, () => { task.solution(dir); const after = task.check(dir); assert(after.pass === true, `valid solution rejected: ${JSON.stringify(after.detail)}`); return after.detail })
      check(`${task.id}: acceptance rejects a damaged final file`, () => { const victim = task.id === 'parallel-conflict' ? path.join(dir, 'shared.txt') : path.join(dir, 'out', 'derived.txt'); fs.writeFileSync(victim, 'tampered\n', 'utf8'); const bad = task.check(dir); assert(bad.pass === false, 'tampered fixture still passed'); task.solution(dir); assert(task.check(dir).pass === true, 'fixture not restorable') })
    } finally { safeRemove(dir) }
  }
  check('restart kill trigger fires once the step-1 artifact exists', () => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cairnline-m4s3-selftest-kill-')); try { const t = getTask('restart-resume'); t.setup(dir); assert(t.killWhen(dir) === false, 'trigger fired early'); writeUtf8(dir, 'notes/input.txt', 'SEED-7\n'); assert(t.killWhen(dir) === true, 'trigger did not fire') } finally { safeRemove(dir) } })
  check('scoreRun marks pass/falseCompletion correctly', () => { const ok = scoreRun({ taskId: 'parallel-conflict', variant: 'vanilla', repeat: 1, completed: true, durationMs: 10.4, usage: { inputTokens: 5, outputTokens: 2, requests: 1 }, costMicros: 12, checkPass: true }); assert(ok.verdict === 'pass' && ok.success === true && ok.falseCompletion === false && ok.durationMs === 10, 'pass scoring'); const fc = scoreRun({ taskId: 'parallel-conflict', variant: 'cairnline', repeat: 1, completed: true, checkPass: false }); assert(fc.verdict === 'fail' && fc.falseCompletion === true, 'false completion scoring'); const crash = scoreRun({ taskId: 'parallel-conflict', variant: 'cairnline', repeat: 1, completed: false, checkPass: false }); assert(crash.verdict === 'fail' && crash.falseCompletion === false, 'crash is not false completion'); return null })
  check('usage extraction/subtraction is pure and monotonic', () => { const events = [{ type: 'assistant/message', data: { usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 10, requests: 1 } } }, { type: 'assistant/message', data: { message: { usage: { inputTokens: 50, outputTokens: 5, cacheReadTokens: 0 } } } }, { type: 'tool/call', data: { name: 'x' } }]; const u = usageFromEvents(events); assert(u.inputTokens === 150 && u.outputTokens === 25 && u.requests === 2, 'usage totals'); const d = subtractUsage({ ...u, inputTokens: u.inputTokens + 7, requests: u.requests + 1 }, u); assert(d.inputTokens === 7 && d.requests === 1 && d.outputTokens === 0, 'usage delta'); return u })
  check('aggregation computes pass/falseCompletion/duration/tokens/cost per task and variant', () => { const runs = [scoreRun({ taskId: 'parallel-conflict', variant: 'vanilla', repeat: 1, completed: true, durationMs: 100, usage: { inputTokens: 10, outputTokens: 4, requests: 1 }, costMicros: 100, checkPass: true }), scoreRun({ taskId: 'parallel-conflict', variant: 'vanilla', repeat: 2, completed: true, durationMs: 200, usage: { inputTokens: 20, outputTokens: 6, requests: 1 }, costMicros: 300, checkPass: false }), scoreRun({ taskId: 'restart-resume', variant: 'vanilla', repeat: 1, completed: false, durationMs: 50, usage: { inputTokens: 1, outputTokens: 1, requests: 1 }, costMicros: 5, checkPass: false })]; const tasks = aggregateRuns(runs); const v = tasks['parallel-conflict'].vanilla; assert(v.runs === 2 && v.passed === 1 && v.successRate === 0.5 && v.taskSuccessRate === 0.5 && v.falseCompletionRate === 0.5, 'rates'); assert(v.meanDurationMs === 150 && v.totalTokensIn === 30 && v.totalTokensOut === 10 && v.totalCostMicros === 400 && v.meanCostMicrosPerRun === 200, 'totals'); const r = tasks['restart-resume'].vanilla; assert(r.runs === 1 && r.passed === 0 && r.falseCompletionRate === 0, 'restart aggregate'); return tasks })
  check('stage3 summary builder folds head-to-head results and rejects non-real reports', () => { const stage2 = { generatedAt: '2026-01-01T00:00:00.000Z', kind: 'm4-stage2-summary-v1', categories: [{ id: 'parallel-conflict', status: 'cairnline-only', cairnline: { pass: true }, vanilla: { status: 'not-supported' } }, { id: 'restart-resume', status: 'cairnline-only', cairnline: { deterministicPass: true, realHostKillPass: true }, vanilla: { status: 'not-supported' } }, { id: 'code-repair', status: 'no-gap', cairnline: { taskSuccessRate: 1 }, vanilla: { taskSuccessRate: 1 } }], verdict: { gaps: [], noGaps: ['code-repair'], cairnlineOnly: ['parallel-conflict', 'restart-resume'], others: [] }, caveat: 's2' }; const runs = [scoreRun({ taskId: 'parallel-conflict', variant: 'vanilla', repeat: 1, completed: true, durationMs: 100, usage: { inputTokens: 10, outputTokens: 4, requests: 1 }, costMicros: 100, checkPass: true }), scoreRun({ taskId: 'parallel-conflict', variant: 'cairnline', repeat: 1, completed: true, durationMs: 90, usage: { inputTokens: 10, outputTokens: 3, requests: 1 }, costMicros: 90, checkPass: true }), scoreRun({ taskId: 'restart-resume', variant: 'vanilla', repeat: 1, completed: false, checkPass: false }), scoreRun({ taskId: 'restart-resume', variant: 'cairnline', repeat: 1, completed: true, durationMs: 50, usage: { inputTokens: 5, outputTokens: 2, requests: 1 }, costMicros: 40, checkPass: true })]; const fake = { kind: 'm4-stage3-ab', realProvider: true, generatedAt: '2026-01-01T00:00:00.000Z', repeats: 1, dshVersion: 'test', node: 'test', tasks: aggregateRuns(runs.map((r) => ({ ...r, verdict: r.verdict }))), runs }; const s3 = buildStage3Summary({ stage3: fake, stage2, now: '2026-01-01T00:00:00.000Z' }); const pc = s3.categories.find((c) => c.id === 'parallel-conflict'); assert(pc.status === 'no-gap' && pc.cairnline.pass === true && pc.cairnline.runs === 1 && pc.cairnline.totalTokensOut === 3 && pc.vanilla.runs === 1, 'parallel fold'); const rr = s3.categories.find((c) => c.id === 'restart-resume'); assert(rr.status === 'gap' && rr.cairnline.deterministicPass === true && rr.cairnline.taskSuccessRate === 1 && rr.vanilla.taskSuccessRate === 0, 'restart fold'); assert(s3.categories.length === 3 && s3.verdict.gaps.includes('restart-resume'), 'verdict'); let threw = false; try { buildStage3Summary({ stage3: { kind: 'm4-stage3-ab-selftest', realProvider: false, runs: [] }, stage2 }) } catch { threw = true } assert(threw, 'self-test report must be rejected as benchmark data'); return s3.verdict })
  check('credential check is fail-closed when DEEPSEEK_API_KEY is absent (env only)', () => { const missing = checkCredentials({}); assert(missing.ok === false && missing.code === 'MISSING_API_KEY', 'empty env must fail closed'); assert(/DEEPSEEK_API_KEY missing/.test(missing.message) && /--self-test/.test(missing.message), 'missing clear error message'); assert(checkCredentials({ DEEPSEEK_API_KEY: 'sk-test-placeholder' }).ok === true, 'present key accepted'); return { emptyEnv: missing.code, message: missing.message } })
  const pass = checks.every((c) => c.pass)
  return { generatedAt: new Date().toISOString(), kind: 'm4-stage3-ab-selftest', realProvider: false, pass, checks, note: 'Offline self-test only: verifies task definitions, fixtures, pure scoring/aggregation and fail-closed behavior. Contains NO real-provider measurements and must never be used as benchmark data or a summary.' }
}

function parseArg(args, n, d) { const i = args.indexOf(n); return i >= 0 && args[i + 1] ? args[i + 1] : d }

// CLI entry as a function returning an exit code (no process.exit), so tests can
// exercise exactly the same code path in-process, even where spawning children
// is blocked by a sandbox.
export async function cli(args, { env = process.env, log = (...a) => console.log(...a), error = (...a) => console.error(...a) } = {}) {
  const selfTestMode = args.includes('--self-test')
  if (selfTestMode) {
    const report = await selfTest()
    const out = path.resolve(REPO_ROOT, parseArg(args, '--self-test-out', 'evals/reports/m4-stage3-ab-selftest.json'))
    if (path.basename(out).toLowerCase() === 'm4-stage3-ab.json') { error('m4-stage3-ab: --self-test-out must not point at the real report path'); return 2 }
    const md = ['# M4 stage-3 A/B self-test (offline, no real provider)', '', `- generated: ${report.generatedAt}`, `- result: ${report.pass ? 'PASS' : 'FAIL'}`, ...report.checks.map((c) => `- [${c.pass ? 'PASS' : 'FAIL'}] ${c.name}${c.pass ? '' : ' — ' + c.detail}`), '', '> ' + report.note, ''].join('\n')
    try { fs.mkdirSync(path.dirname(out), { recursive: true }); fs.writeFileSync(out, JSON.stringify(report, null, 2) + '\n', 'utf8'); fs.writeFileSync(out.replace(/\.json$/i, '.md'), md, 'utf8') } catch (e) { error('m4-stage3-ab self-test: failed to write self-test report:', e.message) }
    log(md); return report.pass ? 0 : 1
  }
  const credential = checkCredentials(env)
  if (!credential.ok) { error('m4-stage3-ab: ' + credential.message); return 2 }
  const apiKey = env.DEEPSEEK_API_KEY
  const baseUrl = env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com/anthropic'; const model = env.DEEPSEEK_MODEL || null
  const repeats = Math.max(1, Number(parseArg(args, '--repeats', '3')) || 3); const timeoutMs = Math.max(1000, Number(parseArg(args, '--timeout', '180000')) || 180000)
  const outJson = path.resolve(REPO_ROOT, parseArg(args, '--out', 'evals/reports/m4-stage3-ab.json')); const outMd = outJson.replace(/\.json$/i, '.md')
  if (/m4-stage3-ab-selftest\.json$/i.test(outJson)) { error('m4-stage3-ab: refusing to write a real-provider report over the self-test report path'); return 2 }
  try {
    const maxAttempts = Math.max(1, Number(parseArg(args, '--max-attempts', '3')) || 3)
    const report = await runRealAB({ apiKey, baseUrl, model, reps: repeats, timeoutMs, maxAttempts })
    fs.mkdirSync(path.dirname(outJson), { recursive: true }); fs.writeFileSync(outJson, JSON.stringify(report, null, 2) + '\n', 'utf8')
    const md = renderStage3Markdown(report); fs.writeFileSync(outMd, md, 'utf8'); log(md); return 0
  } catch (err) {
    const message = redact(err?.message ?? err, apiKey); const failed = { generatedAt: new Date().toISOString(), kind: 'm4-stage3-ab', realProvider: true, pass: false, error: message }
    try { fs.mkdirSync(path.dirname(outJson), { recursive: true }); fs.writeFileSync(outJson, JSON.stringify(failed, null, 2) + '\n', 'utf8'); fs.writeFileSync(outMd, `# M4 stage-3 real-provider task A/B\n\n- result: **FAIL**\n- error: ${message}\n`, 'utf8') } catch {}
    error('m4-stage3-ab failed:', message); return 1
  }
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === path.resolve(SELF).toLowerCase()
if (invokedDirectly) cli(process.argv.slice(2)).then((code) => { if (code) process.exitCode = code }, (e) => { console.error('m4-stage3-ab failed:', e?.message ?? e); process.exitCode = 1 })
