#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Build a standalone offline QEMU microVM runtime bundle directory (ADR-0057):
// <out>/qemu/**, <out>/cache/{vmlinuz-virt,alpine-minirootfs.tar.gz}, manifest.json
// with SHA-256 hashes. The bundle needs no network/Docker/WSL at runtime.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { verifyQemuBundle } from '../src/mission/qemu-container.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'); const args = process.argv.slice(2); const arg = (n, d) => { const i = args.indexOf(n); return i >= 0 && args[i + 1] ? args[i + 1] : d }
const source = path.resolve(arg('--source', process.env.CAIRNLINE_QEMU_RUNTIME_DIR ?? 'D:/dsh/cairnline-runtime'))
const out = path.resolve(arg('--out', path.join(os.homedir(), '.dsh', 'cairnline', 'runtime', 'qemu-offline-bundle')))
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex')
const need = ['qemu/qemu-system-x86_64.exe', 'qemu/qemu-system-x86_64w.exe', 'cache/vmlinuz-virt', 'cache/alpine-minirootfs.tar.gz']
for (const rel of need) if (!fs.existsSync(path.join(source, rel))) throw new Error(`source runtime missing ${rel} (run scripts/provision-qemu-runtime.mjs first)`)
// Preserve known pinned source hashes when present in source manifest; otherwise hash actual files.
const pinned = new Map()
try { const m = JSON.parse(fs.readFileSync(path.join(source, 'manifest.json'), 'utf8')); if (m.kernel) pinned.set('cache/vmlinuz-virt', m.kernel); if (m.minirootfs) pinned.set('cache/alpine-minirootfs.tar.gz', m.minirootfs) } catch { /* optional */ }
for (const [rel, expected] of pinned) { const actual = sha(path.join(source, rel)); if (actual !== expected) throw new Error(`source asset hash mismatch ${rel}`) }
if (fs.existsSync(out)) fs.rmSync(out, { recursive: true, force: true })
fs.mkdirSync(out, { recursive: true })
console.log(`[bundle] copying ${source} -> ${out}`)
fs.cpSync(path.join(source, 'qemu'), path.join(out, 'qemu'), { recursive: true, force: true })
fs.mkdirSync(path.join(out, 'cache'), { recursive: true })
for (const rel of ['cache/vmlinuz-virt', 'cache/alpine-minirootfs.tar.gz']) fs.copyFileSync(path.join(source, rel), path.join(out, rel))
const assets = {}
for (const rel of [...need, ...['qemu/qemu-system-x86_64.exe', 'cache/vmlinuz-virt', 'cache/alpine-minirootfs.tar.gz']]) assets[rel] = sha(path.join(out, rel))
const manifest = { format: 'cairnline-qemu-offline-bundle-v1', builtAt: new Date().toISOString(), qemuVersion: '11.2.0', alpineVersion: '3.25.0', platform: 'windows-x64', qemuExecutable: 'qemu/qemu-system-x86_64.exe', kernel: 'cache/vmlinuz-virt', rootfs: 'cache/alpine-minirootfs.tar.gz', assets }
fs.writeFileSync(path.join(out, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8')
const check = verifyQemuBundle(out); if (!check.ok) throw new Error(`bundle verification failed: ${check.errors.join('; ')}`)
console.log(`[ok] offline bundle built & verified: ${out}`)
console.log(`Use: node scripts/m3-qemu-container-smoke.mjs --runtime-dir "${out}" --out evals/reports/m3-qemu-container-offline.json`)
