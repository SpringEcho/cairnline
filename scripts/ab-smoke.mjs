#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// M2 gate instrument: deterministic A/B harness for vanilla DSH vs Cairnline.
// It creates a THROWAWAY DSH_HOME under the OS temp directory, two headless
// profiles (one without Cairnline, one with the local bundle linked), runs the
// same one-line task against a loopback mock LLM, and compares the first
// request's resident tool surface. It never touches the user's DSH_HOME/profile.
//
// This is NOT the ADR-0010 G3 real-trajectory benchmark: the LLM is a mock and
// the task is short. It is the repeatable smoke layer beneath that benchmark.
//
// Env overrides: DSH_INSTALL_DIR, DSH_NODE_EXECUTABLE, DSH_HOME is forced to temp.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { TokenEstimator } from '../src/context/tokenizer.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const installDir = process.env.DSH_INSTALL_DIR || 'C:/Users/Fancy/AppData/Roaming/npm/node_modules/@deepseek-ai/dsh'
const nodeExe = process.env.DSH_NODE_EXECUTABLE || process.execPath
const dshBin = path.join(installDir, 'lib', 'bin.js')
const mockEntry = path.join(installDir, 'node_modules', '@deepseek-ai', 'dsh-llm-mock-server', 'lib', 'index.js')
const args = process.argv.slice(2)
function arg(name, fallback) {
  const i = args.indexOf(name)
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback
}
const outJson = path.resolve(root, arg('--out', 'evals/reports/ab-mock.json'))
const outMd = outJson.replace(/\.json$/i, '.md')

if (!fs.existsSync(dshBin) || !fs.existsSync(mockEntry)) {
  console.error('ab-smoke: DSH install not found. Set DSH_INSTALL_DIR to a @deepseek-ai/dsh package directory.')
  console.error(`  dshBin=${dshBin}`)
  process.exit(2)
}
const dshVersion = JSON.parse(fs.readFileSync(path.join(installDir, 'package.json'), 'utf8')).version
const estimator = new TokenEstimator()

function walk(dir) {
  if (!fs.existsSync(dir)) return []
  const out = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isSymbolicLink()) continue
    if (entry.isDirectory()) out.push(...walk(full))
    else out.push(full)
  }
  return out
}

function safeRemove(dir) {
  // Remove symlinks first so Windows directory removal never follows a link
  // back into the repository or profile.
  const scan = (current) => {
    if (!fs.existsSync(current)) return
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name)
      if (entry.isSymbolicLink()) {
        try { fs.unlinkSync(full) } catch { /* best effort */ }
      } else if (entry.isDirectory()) scan(full)
    }
  }
  try { scan(dir); fs.rmSync(dir, { recursive: true, force: true }) } catch { /* best effort */ }
}

const tempHome = fs.mkdtempSync(path.join(os.tmpdir(), 'cairnline-ab-'))
const childEnv = (extra = {}) => ({ ...process.env, DSH_HOME: tempHome, ...extra })
function runDsh(argv, extraEnv = {}, timeout = 120000) {
  return spawnSync(nodeExe, [dshBin, ...argv], { env: childEnv(extraEnv), encoding: 'utf8', timeout, maxBuffer: 16 * 1024 * 1024 })
}

// Async variant for calls that need the in-process mock LLM server to keep
// serving HTTP while the child runs. spawnSync would block this event loop.
function runDshAsync(argv, extraEnv = {}, timeout = 120000) {
  return new Promise((resolve) => {
    const child = spawn(nodeExe, [dshBin, ...argv], { env: childEnv(extraEnv), stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      try { child.kill() } catch { /* ignore */ }
      settled = true
      resolve({ status: null, stdout, stderr: stderr + '\n[ab-smoke] timeout' })
    }, timeout)
    child.stdout.on('data', (chunk) => { stdout += chunk })
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.on('error', (error) => {
      if (settled) return
      clearTimeout(timer); settled = true
      resolve({ status: null, stdout, stderr: stderr + '\n' + error.message })
    })
    child.on('close', (code) => {
      if (settled) return
      clearTimeout(timer); settled = true
      resolve({ status: code, stdout, stderr })
    })
  })
}

let server
try {
  for (const profile of ['ab-vanilla', 'ab-cairnline']) {
    const created = runDsh(['--profile', profile, '--from-default-profile', 'headless', '--dump-config'])
    if (created.status !== 0) throw new Error(`profile creation failed for ${profile}: ${(created.stderr || created.stdout || '').slice(-800)}`)
  }
  const added = runDsh(['plugin', '--profile', 'ab-cairnline', 'add', root], {}, 180000)
  if (added.status !== 0) throw new Error(`bundle install failed: ${(added.stderr || added.stdout || '').slice(-1200)}`)

  const mock = await import(pathToFileURL(mockEntry).href)
  server = await mock.startMockLlmServer({ port: 0, apiKey: 'mock-key', sequence: ['success'], repeatLast: true, successText: 'Hello from mock LLM.' })

  const runVariant = async (profile) => {
    const before = new Set(walk(path.join(tempHome, 'sessions')))
    const startedAt = Date.now()
    const run = await runDshAsync(['--profile', profile, 'Reply with hello.'], { DEEPSEEK_BASE_URL: `${server.baseURL}/v1`, DEEPSEEK_API_KEY: 'mock-key' }, 120000)
    const newSessions = walk(path.join(tempHome, 'sessions')).filter((f) => !before.has(f) && f.endsWith('.jsonl.zstd'))
    if (run.status !== 0) return { exitCode: run.status, stdout: (run.stdout || '').trim(), stderrTail: (run.stderr || '').slice(-800), toolsCount: 0, schemaTokens: 0, toolNames: [] }
    const sessionFile = newSessions.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0]
    let tools = []
    let events = []
    if (sessionFile) {
      const text = zlib.zstdDecompressSync(fs.readFileSync(sessionFile)).toString('utf8')
      events = text.split('\n').filter(Boolean).map((line) => JSON.parse(line))
      const header = events.find((event) => event.type === 'request/header')
      tools = header?.data?.header?.tools ?? []
    }
    const ledgerPath = path.join(tempHome, 'cairnline', 'ledger', 'events.jsonl')
    let ledger = null
    if (profile === 'ab-cairnline' && fs.existsSync(ledgerPath)) {
      const ledgerEvents = fs.readFileSync(ledgerPath, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line))
      const count = (type) => ledgerEvents.filter((event) => event.type === type).length
      ledger = { events: ledgerEvents.length, accountsOpened: count('account.opened'), reserved: count('budget.reserved'), settled: count('budget.settled') }
    }
    return {
      exitCode: run.status,
      stdoutFirstLine: (run.stdout || '').trim().split('\n')[0] ?? '',
      stderrTail: (run.stderr || '').slice(-800),
      durationMs: Date.now() - startedAt,
      sessionEvents: events.length,
      requestHeaders: events.filter((event) => event.type === 'request/header').length,
      toolsCount: tools.length,
      schemaTokens: estimator.estimateTools(tools),
      toolNames: tools.map((tool) => tool.name).sort(),
      ledger,
    }
  }

  const vanilla = await runVariant('ab-vanilla')
  const cairnline = await runVariant('ab-cairnline')
  if (vanilla.exitCode !== 0 || cairnline.exitCode !== 0) throw new Error(`variant failed: vanilla=${vanilla.exitCode} cairnline=${cairnline.exitCode}`)
  const report = {
    generatedAt: new Date().toISOString(),
    kind: 'deterministic mock A/B smoke (not ADR-0010 G3 real-trajectory benchmark)',
    dshVersion, node: process.version, provider: 'loopback mock LLM (success)', task: 'Reply with hello.',
    variants: { vanilla, cairnline },
    delta: {
      toolsCount: cairnline.toolsCount - vanilla.toolsCount,
      schemaTokens: cairnline.schemaTokens - vanilla.schemaTokens,
      schemaTokensReductionPct: vanilla.schemaTokens > 0 ? Number(((1 - cairnline.schemaTokens / vanilla.schemaTokens) * 100).toFixed(1)) : null,
    },
    caveat: 'Short headless profile with a mock provider. It verifies the harness and a narrow tool-surface delta only; it does not satisfy M2 gate G3 (real vanilla DSH A/B with long auto-review sessions).',
  }
  fs.mkdirSync(path.dirname(outJson), { recursive: true })
  fs.writeFileSync(outJson, JSON.stringify(report, null, 2) + '\n', 'utf8')
  const md = [
    '# Deterministic mock A/B smoke — vanilla DSH vs Cairnline',
    '',
    `- generated: ${report.generatedAt}`,
    `- DSH: ${dshVersion}; Node: ${process.version}; provider: loopback mock LLM`,
    `- task: "${report.task}"`,
    '',
    '| Variant | Exit | Resident tools | Estimated schema tokens | Session events | Ledger |',
    '|---|---:|---:|---:|---:|---|',
    `| vanilla DSH | ${vanilla.exitCode} | ${vanilla.toolsCount} | ${vanilla.schemaTokens} | ${vanilla.sessionEvents} | — |`,
    `| DSH + Cairnline | ${cairnline.exitCode} | ${cairnline.toolsCount} | ${cairnline.schemaTokens} | ${cairnline.sessionEvents} | ${cairnline.ledger ? `${cairnline.ledger.reserved} reserved / ${cairnline.ledger.settled} settled` : 'none'} |`,
    '',
    `Delta: ${report.delta.toolsCount} tools, ${report.delta.schemaTokens} estimated schema tokens (${report.delta.schemaTokensReductionPct}% reduction).`,
    '',
    `> ${report.caveat}`,
    '',
  ].join('\n')
  fs.writeFileSync(outMd, md, 'utf8')
  console.log(md)
  console.log(`Wrote ${path.relative(root, outJson)} and ${path.relative(root, outMd)}`)
} finally {
  if (server) await server.close().catch(() => {})
  safeRemove(tempHome)
}
