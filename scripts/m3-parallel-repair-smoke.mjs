#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// M3 parallel repair acceptance (ADR-0051): real git repo + MissionRuntime +
// parallel DAG driver + per-attempt worktrees + MergeQueue conflict resolver +
// stale-worker fencing. Throwaway temp dirs only; deterministic, no network.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { MissionRuntime } from '../src/mission/runtime.js'
import { MissionDriver, FunctionWorkerAdapter, FunctionEvaluator } from '../src/mission/driver.js'
import { WorktreeManager, MergeQueue } from '../src/mission/worktree.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2); const arg = (n, d) => { const i = args.indexOf(n); return i >= 0 && args[i + 1] ? args[i + 1] : d }
const outJson = path.resolve(root, arg('--out', 'evals/reports/m3-parallel-repair.json')); const outMd = outJson.replace(/\.json$/i, '.md')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), `cairnline-m3-repair-${prefix}-`))
const rm = (d) => { try { fs.rmSync(d, { recursive: true, force: true }) } catch {} }
const readNorm = (p) => fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n')
const gitRun = (cwd, a) => { const r = spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@local', ...a], { cwd, encoding: 'utf8', windowsHide: true }); if (r.status !== 0) throw new Error(`git ${a.join(' ')}: ${r.stderr || r.stdout}`); return r.stdout.trim() }
const repo = tmp('repo'); const wtRoot = tmp('wt'); const integrationRoot = tmp('integration')
let report = null
try {
  gitRun(repo, ['init', '-b', 'main']); fs.writeFileSync(path.join(repo, 'shared.txt'), 'value=base\n'); fs.writeFileSync(path.join(repo, 'base.txt'), 'base\n'); gitRun(repo, ['add', '-A']); gitRun(repo, ['commit', '-m', 'init'])
  const manager = new WorktreeManager({ repoDir: repo, worktreeDir: wtRoot })
  const queue = new MergeQueue({ repoDir: repo, targetBranch: 'cairnline/integration', baseRef: 'main', worktreeDir: path.join(integrationRoot, 'integration'), queueFile: path.join(integrationRoot, 'queue.json') })

  // Parallel repair misison: a/b write independent files, c/d conflict on shared.txt.
  let now = 2_000_000; const rt = new MissionRuntime({ clock: () => now })
  rt.createMission({ id: 'parallel-repair', goal: 'parallel repair acceptance' })
  rt.acceptPlan('parallel-repair', { tasks: [
    { id: 'a', goal: 'add a.txt', maxAttempts: 2 }, { id: 'b', goal: 'add b.txt', maxAttempts: 2 },
    { id: 'c', goal: 'change shared to c', maxAttempts: 2 }, { id: 'd', goal: 'change shared to d', maxAttempts: 2 },
  ] })
  rt.armMission('parallel-repair', { expectedRevision: rt.getMission('parallel-repair').revision }); rt.startMission('parallel-repair', { expectedRevision: rt.getMission('parallel-repair').revision })
  const commits = [] // { taskId, attemptId, branch, commit }
  const worker = new FunctionWorkerAdapter({ id: 'parallel-worker', sessionId: ({ task }) => `parallel-session-${task.id}`, run: async ({ task, attempt }) => {
    await sleep(task.id === 'c' || task.id === 'd' ? 60 : 40)
    const wt = manager.create({ taskId: task.id, attemptId: attempt.id, baseRef: 'main' })
    if (task.id === 'a') fs.writeFileSync(path.join(wt.path, 'a.txt'), 'from a\n')
    else if (task.id === 'b') fs.writeFileSync(path.join(wt.path, 'b.txt'), 'from b\n')
    else fs.writeFileSync(path.join(wt.path, 'shared.txt'), `value=${task.id}\n`)
    const c = manager.commitWorktree(wt.path, `repair ${task.id}`); commits.push({ taskId: task.id, attemptId: attempt.id, branch: c.branch, commit: c.commit, worktreePath: wt.path })
    return { output: { branch: c.branch, commit: c.commit } }
  } })
  const evaluator = new FunctionEvaluator({ id: 'parallel-evaluator', evaluate: async ({ task, attempt }) => ({ verdict: 'pass', evidence: [{ hash: `sha256:${task.id}:${attempt.id}` }], reason: `repaired ${task.id}` }) })
  const driver = new MissionDriver({ runtime: rt })
  const conflictCalls = []
  const result = await driver.runParallel('parallel-repair', { worker, evaluator, concurrency: 2, mergeQueue: queue, resolveMergeConflict: async ({ item, conflicts, worktreePath }) => {
    conflictCalls.push({ item: item.id, conflicts: [...conflicts] })
    if (!conflicts.includes('shared.txt')) return false
    fs.writeFileSync(path.join(worktreePath, 'shared.txt'), 'value=resolved-c+d\n')
  } })

  // Stale-worker fencing: claim with short TTL, expire lease, orphan, reject old epoch submit, then epoch 2 completes.
  let staleNow = 1_000_000; const staleRt = new MissionRuntime({ clock: () => staleNow })
  staleRt.createMission({ id: 'stale-demo', goal: 'stale worker fencing' }); staleRt.acceptPlan('stale-demo', { tasks: [{ id: 'stale-task', goal: 'detect stale worker', maxAttempts: 2 }] })
  staleRt.armMission('stale-demo', { expectedRevision: staleRt.getMission('stale-demo').revision }); staleRt.startMission('stale-demo', { expectedRevision: staleRt.getMission('stale-demo').revision })
  const oldAttempt = staleRt.claimTask('stale-task', { workerId: 'old-worker', sessionId: 'old-session', missionId: 'stale-demo', ttlMs: 100 })
  staleNow += 250; const orphanResult = staleRt.recoverOrphans({ now: staleNow, missionId: 'stale-demo' })
  let staleErrorCode = null; try { staleRt.submitAttempt(oldAttempt.id, { epoch: oldAttempt.epoch, output: { forged: true } }) } catch (e) { staleErrorCode = e.code ?? e.message }
  const newAttempt = staleRt.claimTask('stale-task', { workerId: 'new-worker', sessionId: 'new-session', missionId: 'stale-demo', ttlMs: 60000 })
  staleRt.submitAttempt(newAttempt.id, { epoch: newAttempt.epoch, output: { recovered: true } }); staleRt.recordEvaluation('stale-task', { attemptId: newAttempt.id, epoch: newAttempt.epoch, verdict: 'pass', evidence: [{ hash: 'sha256:stale-fence' }], missionId: 'stale-demo' })

  const state = rt.getState('parallel-repair'); const integrationPath = queue.integrationPath
  const checks = {
    parallelMissionCompleted: result.status === 'completed' && rt.getMission('parallel-repair').status === 'completed',
    fourTasksDone: state.tasks.length === 4 && state.tasks.every((t) => t.status === 'done'),
    boundedParallelismObserved: result.maxConcurrent === 2,
    fourIndependentWorktreesAndBranches: commits.length === 4 && new Set(commits.map((c) => c.branch)).size === 4 && new Set(commits.map((c) => c.worktreePath)).size === 4 && commits.every((c) => c.commit && c.branch),
    fourBranchesIntegrated: result.mergeResults.length === 4 && result.mergeResults.every((r) => r.status === 'merged') && queue.status().integrated.length === 4 && result.mergePending === 0,
    conflictWasDetectedAndResolved: conflictCalls.length === 1 && conflictCalls[0].conflicts.includes('shared.txt') && readNorm(path.join(integrationPath, 'shared.txt')) === 'value=resolved-c+d\n' && queue.escalationsList().every((e) => e.status === 'resolved'),
    mergedFilesPresent: readNorm(path.join(integrationPath, 'a.txt')) === 'from a\n' && readNorm(path.join(integrationPath, 'b.txt')) === 'from b\n',
    primaryWorktreeUntouched: readNorm(path.join(repo, 'shared.txt')) === 'value=base\n' && !fs.existsSync(path.join(repo, 'a.txt')) && !fs.existsSync(path.join(repo, 'b.txt')),
    staleWorkerRejected: orphanResult.recovered === 1 && staleErrorCode !== null && oldAttempt.status !== 'settled',
    newEpochCompletedAfterFencing: newAttempt.epoch === 2 && staleRt.getMission('stale-demo').status === 'completed' && staleRt.getState('stale-demo').attempts[0].status === 'orphaned' && staleRt.getState('stale-demo').attempts[1].status === 'settled',
  }
  const pass = Object.values(checks).every(Boolean)
  report = { generatedAt: new Date().toISOString(), kind: 'M3 parallel repair acceptance (deterministic, local real git; no network)', pass, checks,
    parallel: { missionId: 'parallel-repair', status: result.status, steps: result.steps, maxConcurrent: result.maxConcurrent, commits, mergeResults: result.mergeResults.map((r) => ({ id: r.id, status: r.status, mergeCommit: r.mergeCommit, resolvedConflicts: r.resolvedConflicts ?? [] })), conflictCalls, integratedCount: queue.status().integrated.length, integrationHead: gitRun(integrationPath, ['rev-parse', 'HEAD']), integrationPath },
    stale: { missionId: 'stale-demo', oldAttempt: { id: oldAttempt.id, epoch: oldAttempt.epoch, status: oldAttempt.status }, orphanRecovered: orphanResult.recovered, staleErrorCode, newAttempt: { id: newAttempt.id, epoch: newAttempt.epoch }, finalStatus: staleRt.getMission('stale-demo').status, attempts: staleRt.getState('stale-demo').attempts.map((a) => ({ id: a.id, epoch: a.epoch, status: a.status })) }, caveat: 'Deterministic local acceptance with real git worktrees/merge commits; worker/evaluator are in-process functions (no LLM/network).' }
  fs.mkdirSync(path.dirname(outJson), { recursive: true }); fs.writeFileSync(outJson, JSON.stringify(report, null, 2) + '\n', 'utf8')
  const md = ['# M3 parallel repair acceptance', '', `- generated: ${report.generatedAt}`, `- result: **${pass ? 'PASS' : 'FAIL'}**`, '', '| Check | Result |', '|---|---|', ...Object.entries(checks).map(([k, v]) => `| ${k} | ${v ? 'PASS' : 'FAIL'} |`), '', `- parallel: status=${result.status}, steps=${result.steps}, maxConcurrent=${result.maxConcurrent}, worktrees/branches=${commits.length}, mergeResults=${result.mergeResults.map((r) => r.status).join(',')}, integrationHead=${report.parallel.integrationHead.slice(0, 12)}`, `- conflict resolver calls=${conflictCalls.length} (${conflictCalls[0]?.item}:${conflictCalls[0]?.conflicts?.join(',')}), shared.txt=${readNorm(path.join(integrationPath, 'shared.txt')).trim()}`, `- stale: orphanRecovered=${orphanResult.recovered}, staleErrorCode=${staleErrorCode}, epochs=${report.stale.attempts.map((a) => `${a.epoch}:${a.status}`).join('->')}, final=${report.stale.finalStatus}`, '', `> ${report.caveat}`, ''].join('\n')
  fs.writeFileSync(outMd, md, 'utf8'); console.log(md); if (!pass) process.exitCode = 1
} catch (error) {
  const failed = { generatedAt: new Date().toISOString(), pass: false, error: error?.message ?? String(error) }
  try { fs.mkdirSync(path.dirname(outJson), { recursive: true }); fs.writeFileSync(outJson, JSON.stringify(failed, null, 2) + '\n', 'utf8'); fs.writeFileSync(outMd, `# M3 parallel repair acceptance\n\n- result: **FAIL**\n- error: ${error?.message ?? error}\n`, 'utf8') } catch {}
  console.error('m3-parallel-repair-smoke failed:', error?.message ?? error); process.exitCode = 1
} finally { rm(repo); rm(wtRoot); rm(integrationRoot) }
