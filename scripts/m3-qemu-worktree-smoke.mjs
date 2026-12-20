#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// ADR-0059: real QEMU microVM worktree snapshot -> guest edit -> file sync back.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { QemuContainerBackend, QemuContainerWorkerAdapter } from '../src/mission/qemu-container.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'); const args = process.argv.slice(2); const arg = (n, d) => { const i = args.indexOf(n); return i >= 0 && args[i + 1] ? args[i + 1] : d }
const runtimeDir = arg('--runtime-dir', process.env.CAIRNLINE_QEMU_RUNTIME_DIR ?? 'D:/dsh/cairnline-runtime/qemu-offline-bundle'); const outJson = path.resolve(root, arg('--out', 'evals/reports/m3-qemu-worktree.json')); const outMd = outJson.replace(/\.json$/i, '.md')
const worktree = fs.mkdtempSync(path.join(os.tmpdir(), 'cairnline-qemu-wt-smoke-')); let report
try {
  fs.writeFileSync(path.join(worktree, 'shared.txt'), 'value=base', 'utf8'); fs.mkdirSync(path.join(worktree, '.git')); fs.writeFileSync(path.join(worktree, '.git', 'ignored'), 'not injected')
  const backend = new QemuContainerBackend({ runtimeDir, timeoutMs: 90000 })
  const script = ['if [ "$(cat /workspace/shared.txt)" != "value=base" ]; then echo "unexpected workspace" >&2; exit 9; fi', 'printf "value=guest" > /workspace/shared.txt', 'printf \'{"output":{"ok":true,"guest":"alpine-microvm"},"files":{"shared.txt":"value=guest","new.txt":"created-in-vm"}}\\n\''].join('\n')
  const adapter = new QemuContainerWorkerAdapter({ backend, script, syncWorktree: true })
  const r = await adapter.run({ worktreePath: worktree, task: { id: 'wt-task' }, missionId: 'm-qemu-wt' })
  const shared = fs.readFileSync(path.join(worktree, 'shared.txt'), 'utf8'); const created = fs.readFileSync(path.join(worktree, 'new.txt'), 'utf8'); const gitIgnored = fs.existsSync(path.join(worktree, '.git', 'ignored'))
  const checks = { guestReceivedWorktreeSnapshot: r.output?.ok === true && r.output?.guest === 'alpine-microvm', sharedFileSyncedToHost: shared === 'value=guest', newFileCreatedInHost: created === 'created-in-vm', dotGitExcluded: gitIgnored === true }
  const pass = Object.values(checks).every(Boolean)
  report = { generatedAt: new Date().toISOString(), pass, checks, runtimeDir, worktreeResult: { shared, created, files: r.files ? Object.keys(r.files) : [] }, caveat: 'Real QEMU microVM guest; guest returns changed files explicitly in JSON envelope and host applies them only when syncWorktree:true; .git/node_modules/binary files are not injected.' }
  fs.mkdirSync(path.dirname(outJson), { recursive: true }); fs.writeFileSync(outJson, JSON.stringify(report, null, 2) + '\n', 'utf8'); fs.writeFileSync(outMd, `# M3 QEMU worktree roundtrip smoke\n\n- generated: ${report.generatedAt}\n- result: **${pass ? 'PASS' : 'FAIL'}**\n\n| Check | Result |\n|---|---|\n${Object.entries(checks).map(([k, v]) => `| ${k} | ${v ? 'PASS' : 'FAIL'} |`).join('\n')}\n\n- shared.txt: \`${shared}\`; new.txt: \`${created}\`; files=${report.worktreeResult.files.join(',')}\n\n> ${report.caveat}\n`, 'utf8'); console.log(JSON.stringify(report, null, 2)); if (!pass) process.exitCode = 1
} catch (error) {
  const failed = { generatedAt: new Date().toISOString(), pass: false, error: error?.message ?? String(error) }; try { fs.writeFileSync(outJson, JSON.stringify(failed, null, 2) + '\n', 'utf8'); fs.writeFileSync(outMd, `# M3 QEMU worktree roundtrip smoke\n\n- result: **FAIL**\n- error: ${failed.error}\n`, 'utf8') } catch {} console.error('qemu worktree smoke failed:', failed.error); process.exitCode = 1
} finally { try { fs.rmSync(worktree, { recursive: true, force: true }) } catch {} }
