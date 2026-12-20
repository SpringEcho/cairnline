#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Provision the pinned QEMU microVM container runtime assets outside git
// (ADR-0056). Windows x64; uses Windows built-in curl.exe and NSIS silent
// installer. Assets: QEMU 11.2 setup (GPL/LGPL), Alpine vmlinuz-virt and
// alpine-minirootfs 3.25.0 x86_64 (MIT). Hashes are pinned below.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawnSync } from 'node:child_process'

const args = process.argv.slice(2); const arg = (n, d) => { const i = args.indexOf(n); return i >= 0 && args[i + 1] ? args[i + 1] : d }
const runtimeDir = path.resolve(arg('--runtime-dir', process.env.CAIRNLINE_QEMU_RUNTIME_DIR ?? path.join(os.homedir(), '.dsh', 'cairnline', 'runtime', 'qemu-container')))
const cache = path.join(runtimeDir, 'cache'); fs.mkdirSync(cache, { recursive: true })
const assets = [
  { key: 'qemu-setup.exe', out: path.join(cache, 'qemu-setup.exe'), url: 'https://qemu.weilnetz.de/w64/qemu-w64-setup-20261218.exe', sha256: '43314f79211c787b33cbee2647fd7dadeb95d805643c34613279663177a1e64a' },
  { key: 'vmlinuz-virt', out: path.join(cache, 'vmlinuz-virt'), url: 'https://dl-cdn.alpinelinux.org/alpine/latest-stable/releases/x86_64/netboot/vmlinuz-virt', sha256: 'e0d2b6564c86a6979191387635e362b980ae948046dc0e4c85112064245adea2' },
  { key: 'alpine-minirootfs.tar.gz', out: path.join(cache, 'alpine-minirootfs.tar.gz'), url: 'https://dl-cdn.alpinelinux.org/alpine/latest-stable/releases/x86_64/alpine-minirootfs-3.25.0-x86_64.tar.gz', sha256: '2ca566adec81d9e0002c2a50366c3a139236bfc9b5763165fd02809613bab568' },
]
const sha = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
for (const a of assets) {
  if (fs.existsSync(a.out) && sha(a.out) === a.sha256) { console.log(`[ok] cached ${a.key}`); continue }
  console.log(`[download] ${a.key} <- ${a.url}`)
  const r = spawnSync('curl.exe', ['-L', '--retry', '3', '--max-time', '900', '-sS', '-o', a.out, a.url], { stdio: 'inherit', env: process.env, windowsHide: true })
  if (r.status !== 0) throw new Error(`download failed: ${a.key} (curl exit ${r.status})`)
  const actual = sha(a.out); if (actual !== a.sha256) throw new Error(`sha256 mismatch for ${a.key}: expected ${a.sha256}, got ${actual}`)
  console.log(`[ok] ${a.key} sha256 verified`)
}
const qemuDir = path.join(runtimeDir, 'qemu'); const qemuExe = path.join(qemuDir, 'qemu-system-x86_64.exe')
if (!fs.existsSync(qemuExe)) {
  console.log('[install] silent QEMU installer ->', qemuDir)
  const r = spawnSync(path.join(cache, 'qemu-setup.exe'), ['/S', `/D=${qemuDir}`], { stdio: 'inherit', windowsHide: true })
  if (r.status !== 0 || !fs.existsSync(qemuExe)) throw new Error(`QEMU silent install failed (exit ${r.status})`)
}
fs.writeFileSync(path.join(runtimeDir, 'manifest.json'), JSON.stringify({ provisionedAt: new Date().toISOString(), qemuInstaller: assets[0].sha256, kernel: assets[1].sha256, minirootfs: assets[2].sha256, qemuExe }, null, 2) + '\n', 'utf8')
console.log(`QEMU microVM runtime ready at ${runtimeDir}`)
console.log(`Set CAIRNLINE_QEMU_RUNTIME_DIR=${runtimeDir} (or pass --runtime-dir to scripts/m3-qemu-container-smoke.mjs)`)
