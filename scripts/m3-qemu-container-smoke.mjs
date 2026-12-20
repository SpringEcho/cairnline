#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// M3 real QEMU microVM container-worker acceptance (ADR-0056). Runs one
// MissionRuntime task inside an ephemeral Alpine Linux microVM (QEMU TCG, no
// Docker/WSL/admin, no disk, -nic none, 256MB RAM) and verifies the result.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { MissionRuntime } from '../src/mission/runtime.js'
import { MissionDriver, FunctionEvaluator } from '../src/mission/driver.js'
import { QemuContainerBackend, QemuContainerWorkerAdapter } from '../src/mission/qemu-container.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'); const args = process.argv.slice(2); const arg = (n, d) => { const i = args.indexOf(n); return i >= 0 && args[i + 1] ? args[i + 1] : d }
const runtimeDir = arg('--runtime-dir', process.env.CAIRNLINE_QEMU_RUNTIME_DIR ?? 'D:/dsh/cairnline-runtime'); const outJson = path.resolve(root, arg('--out', 'evals/reports/m3-qemu-container.json')); const outMd = outJson.replace(/\.json$/i, '.md')
const workerScript = [
  'alpine="$(cat /etc/alpine-release 2>/dev/null)"',
  'arch="$(uname -m)"',
  'net="$(cat /proc/net/dev | grep ":" | grep -v "lo:" | wc -l)"',
  'mnt="$(grep -c " / " /proc/mounts 2>/dev/null)"',
  'printf \'{"output":{"guest":"alpine-microvm","alpine":"%s","arch":"%s","nonLoopbackNics":%s,"rootMounts":%s,"input":%s},"handoff":{"summary":"microVM worker completed"},"checkpoint":{"step":1}}\' "$alpine" "$arch" "$net" "$mnt" "$(cat /input.json)"',
].join('\n')
let report
try {
  const backend = new QemuContainerBackend({ runtimeDir, timeoutMs: 90000 }); const status = backend.status()
  if (!status.available) throw new Error(`QEMU runtime blocked: ${status.code} ${JSON.stringify(status.checked)}`)
  const worker = new QemuContainerWorkerAdapter({ backend, script: workerScript, id: 'qemu-microvm-worker' })
  const rt = new MissionRuntime({ clock: () => Date.now() }); rt.createMission({ id: 'qemu-container-demo', goal: 'Run one task inside ephemeral Alpine QEMU microVM' })
  rt.acceptPlan('qemu-container-demo', { tasks: [{ id: 'microvm-task', goal: 'report guest facts', maxAttempts: 1 }] }); rt.armMission('qemu-container-demo', { expectedRevision: rt.getMission('qemu-container-demo').revision }); rt.startMission('qemu-container-demo', { expectedRevision: rt.getMission('qemu-container-demo').revision })
  const evaluator = new FunctionEvaluator({ id: 'qemu-evaluator', evaluate: async ({ task, attempt }) => ({ verdict: 'pass', evidence: [{ hash: `sha256:${task.id}:${attempt.id}` }], reason: 'microVM task produced guest facts' }) })
  const result = await new MissionDriver({ runtime: rt }).runUntilIdle('qemu-container-demo', { worker, evaluator })
  const state = rt.getState('qemu-container-demo'); const attempt = state.attempts[0]; const output = attempt?.output ?? null; const raw = attempt?.raw ?? null
  // Output is persisted on the attempt; if runtime does not store raw, fetch from trace? MissionRuntime submit stores output only; raw is in worker result not runtime. Read via output + state.
  const checks = {
    qemuRuntimeAvailable: status.available === true,
    missionCompleted: result.status === 'completed' && rt.getMission('qemu-container-demo').status === 'completed' && state.tasks[0].status === 'done',
    workerEnvelopeParsed: Boolean(output && output.guest === 'alpine-microvm' && output.alpine && output.arch),
    guestIsAlpineLinux: output?.guest === 'alpine-microvm' && Boolean(output?.alpine) && output?.arch === 'x86_64',
    noNonLoopbackNetwork: output?.nonLoopbackNics === 0,
    evidenceRecorded: state.evaluations.length === 1 && state.evaluations[0].verdict === 'pass' && state.evaluations[0].evidence.length === 1,
  }
  const pass = Object.values(checks).every(Boolean)
  report = { generatedAt: new Date().toISOString(), kind: 'M3 real QEMU microVM container-worker acceptance (bundled QEMU 11.2 TCG + Alpine 3.25 minirootfs; no Docker/WSL/admin)', pass, checks, runtime: { runtimeDir, status, guest: { alpine: output?.alpine ?? null, arch: output?.arch ?? null, nonLoopbackNics: output?.nonLoopbackNics ?? null, rootMounts: output?.rootMounts ?? null }, note: 'Ephemeral initramfs guest; no disk; -nic none; memory 256MB; QEMU TCG software emulation; worker runs as guest root inside isolated VM.' }, mission: { id: 'qemu-container-demo', status: result.status, steps: result.steps, workerRuns: result.workerRuns, evaluations: result.evaluations, attempts: state.attempts.map((a) => ({ id: a.id, status: a.status, epoch: a.epoch })), output }, caveat: 'This is a real QEMU microVM (stronger than process sandbox) with a bundled runtime directory, but it is not an OCI/Docker container and the runtime assets are provisioned separately from git (see scripts/provision-qemu-runtime). Provider/worker script is deterministic.' }
  fs.mkdirSync(path.dirname(outJson), { recursive: true }); fs.writeFileSync(outJson, JSON.stringify(report, null, 2) + '\n', 'utf8')
  const md = ['# M3 real QEMU microVM container-worker acceptance', '', `- generated: ${report.generatedAt}`, `- result: **${pass ? 'PASS' : 'FAIL'}**`, '', '| Check | Result |', '|---|---|', ...Object.entries(checks).map(([k, v]) => `| ${k} | ${v ? 'PASS' : 'FAIL'} |`), '', `- runtime: ${status.runtime} / ${status.version}; dir=${runtimeDir}`, `- guest: Alpine ${output?.alpine ?? '?'} ${output?.arch ?? '?'}; nonLoopbackNics=${output?.nonLoopbackNics}; rootMounts=${output?.rootMounts}`, `- mission: ${result.status}, steps=${result.steps}, attempts=${state.attempts.map((a) => `${a.epoch}:${a.status}`).join('->')}, evidence=${state.evaluations[0]?.evidence?.length ?? 0}`, '', `> ${report.caveat}`, ''].join('\n')
  fs.writeFileSync(outMd, md, 'utf8'); console.log(md); if (!pass) process.exitCode = 1
} catch (error) {
  const failed = { generatedAt: new Date().toISOString(), pass: false, error: error?.message ?? String(error), stack: error?.stack?.slice(0, 1000) }
  try { fs.mkdirSync(path.dirname(outJson), { recursive: true }); fs.writeFileSync(outJson, JSON.stringify(failed, null, 2) + '\n', 'utf8'); fs.writeFileSync(outMd, `# M3 QEMU microVM container-worker acceptance\n\n- result: **FAIL**\n- error: ${failed.error}\n`, 'utf8') } catch {}
  console.error('m3-qemu-container-smoke failed:', failed.error); process.exitCode = 1
}
