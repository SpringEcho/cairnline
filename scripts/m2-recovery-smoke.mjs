#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// M2 real DSH host strong-kill recovery smoke (ADR-0031).
// Boots a throwaway real DSH headless host with the local Cairnline bundle and
// a scripted loopback Messages provider, runs cairnline_workflow via real tool
// calls, hard-kills the host right after claim, waits for the lease to expire,
// restarts a new host, recovers the orphan, claims a new epoch, submits and
// evaluates with evidence. Never touches the user's DSH_HOME/profile.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const installDir = process.env.DSH_INSTALL_DIR || 'C:/Users/Fancy/AppData/Roaming/npm/node_modules/@deepseek-ai/dsh'
const nodeExe = process.env.DSH_NODE_EXECUTABLE || process.execPath
const dshBin = path.join(installDir, 'lib', 'bin.js')
const args = process.argv.slice(2)
const arg = (name, fallback) => { const i = args.indexOf(name); return i >= 0 && args[i + 1] ? args[i + 1] : fallback }
const outJson = path.resolve(root, arg('--out', 'evals/reports/m2-host-recovery.json'))
const outMd = outJson.replace(/\.json$/i, '.md')
if (!fs.existsSync(dshBin)) { console.error(`m2-recovery-smoke: DSH not found at ${dshBin}`); process.exit(2) }
const dshVersion = JSON.parse(fs.readFileSync(path.join(installDir, 'package.json'), 'utf8')).version
const tempHome = fs.mkdtempSync(path.join(os.tmpdir(), 'cairnline-m2-recovery-'))
const agentsHome = path.join(tempHome, 'agents-home')
const env = { ...process.env, DSH_HOME: tempHome, DSH_AGENTS_HOME: agentsHome }
const missionFile = path.join(tempHome, 'cairnline', 'mission', 'events.jsonl')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const safeRemove = (dir) => {
  const scan = (cur) => { if (!fs.existsSync(cur)) return; for (const e of fs.readdirSync(cur, { withFileTypes: true })) { const full = path.join(cur, e.name); if (e.isSymbolicLink()) { try { fs.unlinkSync(full) } catch {} } else if (e.isDirectory()) scan(full) } }
  try { scan(dir); fs.rmSync(dir, { recursive: true, force: true }) } catch {}
}
const readMissionEvents = () => fs.existsSync(missionFile) ? fs.readFileSync(missionFile, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []
const lastClaim = (text) => { const re = /claimed task=\S+ attempt=([^\s]+) epoch=(\d+)/g; let m, last = null; while ((m = re.exec(text))) last = { attemptId: m[1], epoch: Number(m[2]) }; return last }
const flatten = (value) => { const out = []; const walk = (v) => { if (typeof v === 'string') out.push(v); else if (Array.isArray(v)) v.forEach(walk); else if (v && typeof v === 'object') Object.values(v).forEach(walk) }; walk(value); return out.join('\n') }

const sse = (res, payload) => res.write(`event: ${payload.type}\ndata: ${JSON.stringify(payload)}\n\n`)
async function respondTool(res, id, name, toolArgs) {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' })
  sse(res, { type: 'message_start', message: { id: 'mock-msg-' + id, type: 'message', role: 'assistant', model: 'mock-model', content: [], usage: { input_tokens: 10, output_tokens: 0 } } })
  sse(res, { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'mock-call-' + id, name, input: {} } })
  const json = JSON.stringify(toolArgs); const mid = Math.max(1, Math.floor(json.length / 2))
  for (const part of [json.slice(0, mid), json.slice(mid)]) sse(res, { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: part } })
  sse(res, { type: 'content_block_stop', index: 0 })
  sse(res, { type: 'message_delta', delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 10 } })
  sse(res, { type: 'message_stop' }); res.end()
}
async function respondText(res, id, text) {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' })
  sse(res, { type: 'message_start', message: { id: 'mock-msg-' + id, type: 'message', role: 'assistant', model: 'mock-model', content: [], usage: { input_tokens: 10, output_tokens: 0 } } })
  sse(res, { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })
  sse(res, { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } })
  sse(res, { type: 'content_block_stop', index: 0 })
  sse(res, { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: Math.max(1, text.length) } })
  sse(res, { type: 'message_stop' }); res.end()
}

let phase = 'phase1'
let requestCount = 0
const scriptLog = []
const debugBodies = []
const M = 'recovery-demo', task = 'recover-step'; const evidenceHash = 'sha256:' + 'a'.repeat(64)
// Markers identify the latest durable workflow result in the request history.
// This makes auxiliary LLM calls (e.g. session title) harmless: they see the
// same history and get the same next-step tool call, which only the main loop executes.
const phase1Markers = ['created mission=recovery-demo status=draft revision=1', 'planVersion=1', 'status=ready', 'status=running', 'claimed task=recover-step attempt=']
const phase2Markers = ['session=worker-session-2', 'submitted attempt=', 'verdict=pass', 'status=completed']
const markerIndex = (text, markers) => { let idx = -1; for (let i = 0; i < markers.length; i++) if (text.includes(markers[i])) idx = i; return idx }
const server = http.createServer(async (req, res) => {
  if (req.method !== 'POST' || !new URL(req.url ?? '/', 'http://x').pathname.endsWith('/v1/messages')) { res.writeHead(404); res.end(); return }
  let raw = ''; for await (const chunk of req) raw += chunk
  let body = {}; try { body = JSON.parse(raw) } catch {}
  if (raw.includes('Generate the session title')) return respondText(res, 0, 'Recovery example')
  requestCount += 1
  const text = flatten(body)
  if (debugBodies.length < 5) debugBodies.push({ n: requestCount, len: raw.length, tail: text.slice(-1600) })
  try {
    if (phase === 'phase1') {
      const idx = markerIndex(text, phase1Markers)
      if (idx < 0) { scriptLog.push({ phase, action: 'create' }); return respondTool(res, requestCount, 'cairnline_workflow', { action: 'create', missionId: M, goal: 'Recover an example task after a real DSH host strong kill' }) }
      if (idx === 0) { scriptLog.push({ phase, action: 'plan' }); return respondTool(res, requestCount, 'cairnline_workflow', { action: 'plan', missionId: M, tasks: [{ id: task, goal: 'produce recovery evidence', maxAttempts: 2 }] }) }
      if (idx === 1) { scriptLog.push({ phase, action: 'arm' }); return respondTool(res, requestCount, 'cairnline_workflow', { action: 'arm', missionId: M, expectedRevision: 2 }) }
      if (idx === 2) { scriptLog.push({ phase, action: 'start' }); return respondTool(res, requestCount, 'cairnline_workflow', { action: 'start', missionId: M, expectedRevision: 3 }) }
      if (idx === 3) { scriptLog.push({ phase, action: 'claim-epoch-1' }); return respondTool(res, requestCount, 'cairnline_workflow', { action: 'claim', missionId: M, taskId: task, workerId: 'mock-worker-1', sessionId: 'worker-session-1', ttlMs: 800 }) }
      scriptLog.push({ phase, action: 'hang-before-submit' }); return // host is killed while waiting for this response
    }
    const idx = markerIndex(text, phase2Markers)
    if (idx < 0) { scriptLog.push({ phase, action: 'claim-epoch-2' }); return respondTool(res, requestCount, 'cairnline_workflow', { action: 'claim', missionId: M, taskId: task, workerId: 'mock-worker-2', sessionId: 'worker-session-2', ttlMs: 60000 }) }
    const claim = lastClaim(text)
    if (idx === 0) { if (!claim) throw new Error('no epoch-2 claim found for submit'); scriptLog.push({ phase, action: 'submit', ...claim }); return respondTool(res, requestCount, 'cairnline_workflow', { action: 'submit', missionId: M, attemptId: claim.attemptId, epoch: claim.epoch, output: { recoveredAfterHostKill: true, worker: 'mock-worker-2' }, handoff: { summary: 'Recovered orphaned attempt after host restart', nextSteps: ['evaluate'] } }) }
    if (idx === 1) { if (!claim) throw new Error('no epoch-2 claim found for evaluate'); scriptLog.push({ phase, action: 'evaluate', ...claim }); return respondTool(res, requestCount, 'cairnline_workflow', { action: 'evaluate', missionId: M, taskId: task, attemptId: claim.attemptId, epoch: claim.epoch, verdict: 'pass', evidence: [{ hash: evidenceHash }], reason: 'recovered attempt produced evidence', evaluatorId: 'mock-evaluator' }) }
    if (idx === 2) { scriptLog.push({ phase, action: 'status' }); return respondTool(res, requestCount, 'cairnline_workflow', { action: 'status', missionId: M }) }
    scriptLog.push({ phase, action: 'final-text' }); return respondText(res, requestCount, 'Mission recovery example complete.')
  } catch (error) { scriptLog.push({ phase, action: 'server-error', error: error.message }); res.writeHead(500, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { message: error.message } })) }
})

function spawnDsh(prompt, port) {
  const child = spawn(nodeExe, [dshBin, '--profile', 'm2-recovery', prompt], { cwd: tempHome, env: { ...env, DEEPSEEK_BASE_URL: `http://127.0.0.1:${port}/v1`, DEEPSEEK_API_KEY: 'mock-key' }, stdio: ['ignore', 'pipe', 'pipe'] })
  let stdout = '', stderr = ''; child.stdout.on('data', (c) => { stdout += c }); child.stderr.on('data', (c) => { stderr += c })
  const done = new Promise((resolve) => child.on('close', (code, signal) => resolve({ code, signal, stdout, stderr })))
  return { child, done, output: () => ({ stdout, stderr }) }
}

let pass = false; let errorMessage = null; let run1Result = null; let run2Result = null; let preRestart = null; let postEvents = []; let killedPid = null
const activeChildren = new Set()
try {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve)); const port = server.address().port
  for (const argv of [['--profile', 'm2-recovery', '--from-default-profile', 'headless', '--dump-config'], ['plugin', '--profile', 'm2-recovery', 'add', root]]) {
    const r = spawnSync(nodeExe, [dshBin, ...argv], { cwd: tempHome, env, encoding: 'utf8', timeout: 180000, maxBuffer: 16 * 1024 * 1024 })
    if (r.status !== 0) throw new Error(`setup failed (${argv.join(' ')}): ${(r.stderr || r.stdout || '').slice(-1000)}`)
  }
  const first = spawnDsh('Start the recovery example mission.', port); killedPid = first.child.pid
  activeChildren.add(first.child)
  let sawClaim = false
  for (let i = 0; i < 600; i++) { // up to ~30s for profile start + tool calls
    const events = readMissionEvents(); const types = events.map((e) => e.type)
    if (types.includes('attempt.started')) { sawClaim = true; break }
    if (first.child.exitCode !== null) break
    await sleep(50)
  }
  // Give the host a brief moment to finish the claim tool result and enter the hanging request.
  await sleep(150)
  if (!sawClaim) throw new Error(`epoch-1 claim not observed; requests=${requestCount}; exit=${first.child.exitCode}; stderr=${first.output().stderr.slice(-800)}`)
  preRestart = readMissionEvents()
  first.child.kill('SIGKILL'); run1Result = await first.done
  activeChildren.delete(first.child)
  // Lease TTL is 800ms; wait so the orphan is expired before restarting.
  await sleep(1200)
  phase = 'phase2'
  const second = spawnDsh('Recover and finish the recovery example mission.', port)
  activeChildren.add(second.child)
  run2Result = await Promise.race([second.done, sleep(120000).then(() => { try { second.child.kill('SIGKILL') } catch {} ; throw new Error('run2 timeout') })])
  activeChildren.delete(second.child)
  postEvents = readMissionEvents()
  const rev = (events, type) => { const e = [...events].reverse().find((x) => x.type === type); return e?.data ?? null }
  const missionCompleted = rev(postEvents, 'mission.completed')
  const evalRecorded = rev(postEvents, 'evaluation.recorded')
  // Task completion is derived from a pass evaluation (there is no task.done event).
  const doneEvent = [...postEvents].reverse().find((e) => e.type === 'evaluation.recorded' && e.data?.verdict === 'pass' && e.data?.taskId === 'recover-step')?.data ?? null
  const orphan = rev(postEvents, 'attempt.orphaned')
  const attemptsClaimed = postEvents.filter((e) => e.type === 'attempt.started').map((e) => e.data)
  const evaluations = postEvents.filter((e) => e.type === 'evaluation.recorded').map((e) => e.data)
  const passWithEvidence = evaluations.filter((e) => e.verdict === 'pass' && Array.isArray(e.evidence) && e.evidence.length > 0).length
  const passWithoutEvidence = evaluations.filter((e) => e.verdict === 'pass' && (!Array.isArray(e.evidence) || e.evidence.length === 0)).length
  const completedTasks = new Set(evaluations.filter((e) => e.verdict === 'pass').map((e) => e.taskId)).size
  const falseCompletionRate = completedTasks > 0 ? Number(((passWithoutEvidence + Math.max(0, completedTasks - passWithEvidence)) / completedTasks).toFixed(4)) : null
  const preTypes = preRestart.map((e) => e.type)
  const passChecks = {
    host1Killed: run1Result.code !== 0 && (run1Result.signal === 'SIGKILL' || run1Result.code === null),
    preRestartActive: preTypes.includes('attempt.started') && preTypes.includes('mission.started') && !preTypes.includes('mission.completed'),
    host2Completed: run2Result.code === 0,
    orphanRecovered: Boolean(orphan) && orphan?.reason === 'lease-expired',
    secondEpochClaimed: attemptsClaimed.length >= 2 && attemptsClaimed[1].epoch === 2 && attemptsClaimed[1].sessionId === 'worker-session-2',
    missionCompleted: Boolean(missionCompleted),
    taskDone: Boolean(doneEvent) && doneEvent?.taskId === 'recover-step' && doneEvent?.verdict === 'pass',
    evaluationPassedWithEvidence: Boolean(evalRecorded) && evalRecorded?.verdict === 'pass' && passWithEvidence >= 1 && falseCompletionRate === 0,
    realWorkflowCalls: new Set(scriptLog.map((s) => s.action)).size >= 9,
  }
  pass = Object.values(passChecks).every(Boolean)
  const report = {
    generatedAt: new Date().toISOString(), kind: 'real DSH headless host + loopback scripted Messages provider + Cairnline bundle; strong-kill startup auto-recovery acceptance (NOT a real API provider benchmark)',
    dshVersion, node: process.version, profile: 'm2-recovery', missionId: 'recovery-demo', taskId: 'recover-step',
    pass, checks: passChecks, script: scriptLog,
    host1: { pid: killedPid, exitCode: run1Result.code, signal: run1Result.signal, stdoutTail: run1Result.stdout.slice(-500), stderrTail: run1Result.stderr.slice(-800) },
    host2: { exitCode: run2Result.code, stdoutTail: run2Result.stdout.slice(-500), stderrTail: run2Result.stderr.slice(-800) },
    preRestart: { events: preRestart.length, types: [...new Set(preTypes)], status: preRestart.filter((e) => e.type.startsWith('mission.')).at(-1)?.type ?? null },
    postRestart: { events: postEvents.length, missionCompleted, taskDone: doneEvent, evaluationRecorded: evalRecorded, orphaned: orphan, attemptsClaimed },
    metrics: { completedTasks, passEvaluationsWithEvidence: passWithEvidence, passWithoutEvidence, falseCompletionRate },
    caveat: 'Uses a real DSH headless process loading the local Cairnline bundle and real DSH tool execution; the LLM is a deterministic loopback Messages server, not a live provider. It proves real host process strong-kill recovery: the restarted plugin auto-recovers the expired orphan before any workflow tool call; not provider/model quality or DSH CompactionEngine/Web-slot wiring.',
  }
  fs.mkdirSync(path.dirname(outJson), { recursive: true }); fs.writeFileSync(outJson, JSON.stringify(report, null, 2) + '\n', 'utf8')
  const md = [
    '# M2 real DSH host strong-kill recovery smoke', '',
    `- generated: ${report.generatedAt}`,
    `- DSH ${dshVersion}; Node ${process.version}; profile: m2-recovery; provider: loopback scripted Messages server (deterministic, not real API)`,
    `- mission: ${report.missionId}; task: ${report.taskId}; result: **${pass ? 'PASS' : 'FAIL'}**`, '',
    '| Check | Result |', '|---|---|', ...Object.entries(passChecks).map(([k, v]) => `| ${k} | ${v ? 'PASS' : 'FAIL'} |`), '',
    `- host1 pid ${killedPid} killed: exit=${run1Result.code} signal=${run1Result.signal}`,
    `- pre-restart: ${preRestart.length} mission events; saw attempt.started, no mission.completed`,
    `- host2 exit=${run2Result.code}; mission events=${postEvents.length}; mission.completed=${Boolean(missionCompleted)}; task.pass=${Boolean(doneEvent)}; evaluation=${evalRecorded?.verdict ?? 'none'} evidenceCount=${Array.isArray(evalRecorded?.evidence) ? evalRecorded.evidence.length : 0}`,
    `- epochs claimed: ${attemptsClaimed.map((a) => `${a.epoch}:${a.sessionId}:${a.workerId}`).join(', ')}; orphaned reason=${orphan?.reason ?? 'none'}`,
    `- completedTasks=${completedTasks}; passWithEvidence=${passWithEvidence}; passWithoutEvidence=${passWithoutEvidence}; falseCompletionRate=${falseCompletionRate}`, '',
    `> ${report.caveat}`, '',
  ].join('\n')
  fs.writeFileSync(outMd, md, 'utf8'); console.log(md)
  if (!pass) process.exitCode = 1
} catch (error) {
  errorMessage = error?.message ?? String(error)
  const report = { generatedAt: new Date().toISOString(), kind: 'real DSH headless host strong-kill recovery smoke', pass: false, error: errorMessage, script: scriptLog.slice(0, 30), debugBodies, host1: run1Result, host2: run2Result }
  try { fs.mkdirSync(path.dirname(outJson), { recursive: true }); fs.writeFileSync(outJson, JSON.stringify(report, null, 2) + '\n', 'utf8'); fs.writeFileSync(outMd, `# M2 real DSH host strong-kill recovery smoke\n\n- result: **FAIL**\n- error: ${errorMessage}\n- script: ${JSON.stringify(scriptLog)}\n`, 'utf8') } catch {}
  console.error('m2-recovery-smoke failed:', errorMessage); process.exitCode = 1
} finally {
  for (const child of activeChildren) { try { child.kill('SIGKILL') } catch {} }
  try { server.closeAllConnections?.() } catch {}
  await Promise.race([new Promise((resolve) => server.close(() => resolve())), sleep(500)])
  safeRemove(tempHome)
}
