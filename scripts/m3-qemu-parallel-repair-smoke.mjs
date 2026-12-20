#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// ADR-0060: container parallel repair end-to-end — four real QEMU microVM
// workers edit per-attempt worktrees, host commits branches, runParallel
// auto-enqueues into MergeQueue, resolver settles c/d conflict on shared.txt.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { MissionRuntime } from '../src/mission/runtime.js'
import { MissionDriver, FunctionEvaluator } from '../src/mission/driver.js'
import { WorktreeManager, MergeQueue } from '../src/mission/worktree.js'
import { QemuContainerBackend, QemuWorktreeWorkerAdapter } from '../src/mission/qemu-container.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'); const args = process.argv.slice(2); const arg = (n, d) => { const i = args.indexOf(n); return i >= 0 && args[i + 1] ? args[i + 1] : d }
const runtimeDir = arg('--runtime-dir', process.env.CAIRNLINE_QEMU_RUNTIME_DIR ?? 'D:/dsh/cairnline-runtime/qemu-offline-bundle'); const outJson = path.resolve(root, arg('--out', 'evals/reports/m3-qemu-parallel-repair.json')); const outMd = outJson.replace(/\.json$/i, '.md')
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), `cairnline-m3-qemu-repair-${p}-`)); const rm = (d) => { try { fs.rmSync(d, { recursive: true, force: true }) } catch {} }
const gitRun = (cwd, a) => { const r = spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@local', ...a], { cwd, encoding: 'utf8', windowsHide: true }); if (r.status !== 0) throw new Error(`git ${a.join(' ')}: ${r.stderr || r.stdout}`); return r.stdout.trim() }
const readNorm = (p) => fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n')
const repo = tmp('repo'); const wtRoot = tmp('wt'); const integrationRoot = tmp('integration')
let report
try {
  gitRun(repo, ['init', '-b', 'main']); fs.writeFileSync(path.join(repo, 'shared.txt'), 'value=base\n'); fs.writeFileSync(path.join(repo, 'base.txt'), 'base\n'); gitRun(repo, ['add', '-A']); gitRun(repo, ['commit', '-m', 'init'])
  const manager = new WorktreeManager({ repoDir: repo, worktreeDir: wtRoot }); const queue = new MergeQueue({ repoDir: repo, targetBranch: 'cairnline/integration', baseRef: 'main', worktreeDir: path.join(integrationRoot, 'integration'), queueFile: path.join(integrationRoot, 'queue.json') })
  const backend = new QemuContainerBackend({ runtimeDir, timeoutMs: 90000 }); const status = backend.status(); if (!status.available) throw new Error('QEMU runtime unavailable: ' + JSON.stringify(status.checked))
  const guestScript = [
    'task="$(sed -n \'s/.*"task":{"id":"\\([^"]*\\)".*/\\1/p\' /input.json)"',
    'case "$task" in a) f="a.txt"; c="from-a" ;; b) f="b.txt"; c="from-b" ;; c|d) f="shared.txt"; c="value=$task" ;; *) echo bad task "$task" >&2; exit 8 ;; esac',
    'printf "%s" "$c" > "/workspace/$f"',
    'printf \'{"output":{"task":"%s","guest":"alpine-microvm"},"files":{"%s":"%s"}}\\n\' "$task" "$f" "$c"',
  ].join('\n')
  const worker = new QemuWorktreeWorkerAdapter({ backend, script: guestScript, worktreeManager: manager, baseRef: 'main', id: 'qemu-container-worker' })
  const rt = new MissionRuntime({ clock: () => Date.now() }); rt.createMission({ id: 'qemu-parallel-repair', goal: 'parallel repair inside QEMU microVMs' })
  rt.acceptPlan('qemu-parallel-repair', { tasks: [{ id: 'a', goal: 'add a.txt', maxAttempts: 2 }, { id: 'b', goal: 'add b.txt', maxAttempts: 2 }, { id: 'c', goal: 'change shared to c', maxAttempts: 2 }, { id: 'd', goal: 'change shared to d', maxAttempts: 2 }] })
  rt.armMission('qemu-parallel-repair', { expectedRevision: rt.getMission('qemu-parallel-repair').revision }); rt.startMission('qemu-parallel-repair', { expectedRevision: rt.getMission('qemu-parallel-repair').revision })
  const evaluator = new FunctionEvaluator({ id: 'qemu-evaluator', evaluate: async ({ task, attempt }) => ({ verdict: 'pass', evidence: [{ hash: `sha256:${task.id}:${attempt.id}` }], reason: `microVM repaired ${task.id}` }) })
  const conflictCalls = []
  const result = await new MissionDriver({ runtime: rt }).runParallel('qemu-parallel-repair', { worker, evaluator, concurrency: 2, mergeQueue: queue, resolveMergeConflict: async ({ item, conflicts, worktreePath }) => { conflictCalls.push({ item: item.id, conflicts: [...conflicts] }); if (!conflicts.includes('shared.txt')) return false; fs.writeFileSync(path.join(worktreePath, 'shared.txt'), 'value=resolved-c+d\n') } })
  const state = rt.getState('qemu-parallel-repair'); const outputs = state.attempts.map((a) => a.output ?? {})
  const checks = {
    qemuRuntimeAvailable: status.available === true,
    fourMicroVmWorkersCompleted: result.status === 'completed' && state.tasks.length === 4 && state.tasks.every((t) => t.status === 'done') && outputs.length === 4 && outputs.every((o) => o.guest === 'alpine-microvm'),
    boundedParallelismObserved: result.maxConcurrent === 2,
    fourIndependentCommitsAndBranches: outputs.every((o) => o.branch && o.commit) && new Set(outputs.map((o) => o.branch)).size === 4 && new Set(outputs.map((o) => o.commit)).size === 4,
    autoMergeQueueIntegratedFour: result.mergeResults.length === 4 && result.mergeResults.every((r) => r.status === 'merged') && queue.status().integrated.length === 4 && result.mergePending === 0,
    conflictResolved: conflictCalls.length === 1 && conflictCalls[0].conflicts.includes('shared.txt') && readNorm(path.join(queue.integrationPath, 'shared.txt')) === 'value=resolved-c+d\n' && queue.escalationsList().every((e) => e.status === 'resolved'),
    mergedFilesPresent: readNorm(path.join(queue.integrationPath, 'a.txt')) === 'from-a' && readNorm(path.join(queue.integrationPath, 'b.txt')) === 'from-b',
    primaryWorktreeUntouched: readNorm(path.join(repo, 'shared.txt')) === 'value=base\n' && !fs.existsSync(path.join(repo, 'a.txt')) && !fs.existsSync(path.join(repo, 'b.txt')),
  }
  const pass = Object.values(checks).every(Boolean)
  report = { generatedAt: new Date().toISOString(), kind: 'M3 container parallel repair acceptance: 4 real QEMU microVM workers + per-attempt worktrees + auto MergeQueue + conflict resolver', pass, checks, runtimeDir, parallel: { missionId: 'qemu-parallel-repair', status: result.status, steps: result.steps, maxConcurrent: result.maxConcurrent, branches: outputs.map((o) => o.branch), mergeResults: result.mergeResults.map((r) => ({ id: r.id, status: r.status, resolvedConflicts: r.resolvedConflicts ?? [] })), conflictCalls, integrationHead: gitRun(queue.integrationPath, ['rev-parse', 'HEAD']), integratedCount: queue.status().integrated.length }, caveat: 'Real QEMU TCG microVMs (no Docker/WSL/admin, no disk, -nic none); guest worker script is deterministic (no LLM).' }
  fs.mkdirSync(path.dirname(outJson), { recursive: true }); fs.writeFileSync(outJson, JSON.stringify(report, null, 2) + '\n', 'utf8')
  const md = ['# M3 QEMU microVM parallel repair acceptance', '', `- generated: ${report.generatedAt}`, `- result: **${pass ? 'PASS' : 'FAIL'}**`, '', '| Check | Result |', '|---|---|', ...Object.entries(checks).map(([k, v]) => `| ${k} | ${v ? 'PASS' : 'FAIL'} |`), '', `- mission: ${result.status}, steps=${result.steps}, maxConcurrent=${result.maxConcurrent}, branches=${outputs.length}, integrated=${queue.status().integrated.length}`, `- conflict: calls=${conflictCalls.length} (${conflictCalls[0]?.item}:${conflictCalls[0]?.conflicts?.join(',')}), shared.txt=${readNorm(path.join(queue.integrationPath, 'shared.txt')).trim()}`, `- a.txt=${readNorm(path.join(queue.integrationPath, 'a.txt')).trim()}; b.txt=${readNorm(path.join(queue.integrationPath, 'b.txt')).trim()}; integrationHead=${report.parallel.integrationHead.slice(0, 12)}`, '', `> ${report.caveat}`, ''].join('\n')
  fs.writeFileSync(outMd, md, 'utf8'); console.log(md); if (!pass) process.exitCode = 1
} catch (error) {
  const failed = { generatedAt: new Date().toISOString(), pass: false, error: error?.message ?? String(error) }; try { fs.mkdirSync(path.dirname(outJson), { recursive: true }); fs.writeFileSync(outJson, JSON.stringify(failed, null, 2) + '\n', 'utf8'); fs.writeFileSync(outMd, `# M3 QEMU parallel repair acceptance\n\n- result: **FAIL**\n- error: ${failed.error}\n`, 'utf8') } catch {} console.error('qemu parallel repair smoke failed:', failed.error); process.exitCode = 1
} finally { rm(repo); rm(wtRoot); rm(integrationRoot) }
