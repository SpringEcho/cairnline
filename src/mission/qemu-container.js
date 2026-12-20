// SPDX-License-Identifier: MIT
// M3 self-contained QEMU microVM container backend (ADR-0056).
// Boots a throwaway Alpine Linux guest under bundled QEMU (TCG, no WHPX/admin),
// runs one bounded worker script in an ephemeral initramfs with no disk/network,
// captures serial output between markers, then powers off. No Docker/Podman/WSL.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { spawn } from 'node:child_process'
import crypto from 'node:crypto'

export const QEMU_BLOCKED_CODE = 'QEMU_RUNTIME_UNAVAILABLE'

/** Verify an offline QEMU runtime bundle directory against its manifest.json. */
export function verifyQemuBundle(bundleDir) {
  const dir = path.resolve(bundleDir); const errors = []
  let manifest = null
  try { manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')) } catch { errors.push('manifest.json missing or invalid'); return { ok: false, errors, manifest } }
  if (!manifest.assets || typeof manifest.assets !== 'object') errors.push('manifest.assets missing')
  const required = ['qemu/qemu-system-x86_64.exe', 'cache/vmlinuz-virt', 'cache/alpine-minirootfs.tar.gz']
  for (const rel of required) if (!manifest.assets || typeof manifest.assets[rel] !== 'string') errors.push(`manifest missing required asset ${rel}`)
  for (const [rel, expected] of Object.entries(manifest.assets ?? {})) {
    if (rel.includes('..') || path.isAbsolute(rel)) { errors.push(`unsafe asset path ${rel}`); continue }
    const file = path.join(dir, rel)
    try { const actual = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'); if (actual !== expected) errors.push(`sha256 mismatch for ${rel}`) } catch { errors.push(`missing asset ${rel}`) }
  }
  return { ok: errors.length === 0, errors, manifest }
}

const pad4 = (n) => (4 - (n % 4)) % 4
function cpioEntry(name, mode, data, ino) {
  const nameBytes = Buffer.from(`${name}\0`, 'utf8')
  const fields = [ino, mode, 0, 0, 1, 0, data.length, 0, 0, 0, 0, nameBytes.length, 0]
  const header = Buffer.from('070701' + fields.map((n) => n.toString(16).padStart(8, '0')).join(''), 'ascii')
  const out = [header, nameBytes, Buffer.alloc(pad4(110 + nameBytes.length)), data, Buffer.alloc(pad4(data.length))]
  return Buffer.concat(out)
}
const S_IFREG = 0o100000, S_IFDIR = 0o040000, S_IFLNK = 0o120000
const normName = (raw) => String(raw).replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '').replace(/\/+$/, '')

/** Parse Alpine minirootfs tar.gz into cpio newc entries (preserves symlinks/hardlinks). */
export function minirootfsToCpio(tarGzPath) {
  const tar = zlib.gunzipSync(fs.readFileSync(tarGzPath))
  const entries = new Map()
  let off = 0; let ino = 1; let pendingLong = null
  while (off + 512 <= tar.length) {
    const h = tar.subarray(off, off + 512)
    if (h.every((b) => b === 0)) break
    let name = h.subarray(0, 100).toString('utf8').replace(/\0.*$/, '')
    if (h.subarray(345, 500).toString('utf8').replace(/\0.*$/, '')) name = `${h.subarray(345, 500).toString('utf8').replace(/\0.*$/, '')}/${name}`
    const size = parseInt(h.subarray(124, 136).toString('ascii').replace(/\0.*$/, '').trim() || '0', 8)
    const mode = parseInt(h.subarray(100, 108).toString('ascii').replace(/\0.*$/, '').trim() || '0', 8)
    const type = String.fromCharCode(h[156]); const link = h.subarray(157, 257).toString('utf8').replace(/\0.*$/, '')
    const dataStart = off + 512; const data = tar.subarray(dataStart, dataStart + size); off = dataStart + Math.ceil(size / 512) * 512
    if (type === 'L') { pendingLong = data.toString('utf8').replace(/\0+$/, ''); continue }
    if (type === 'x' || type === 'g') continue
    if (pendingLong) { name = pendingLong; pendingLong = null }
    const clean = normName(name); if (!clean) continue
    entries.set(clean, { name: clean, type, mode, link, data })
  }
  return { entries, toCpio(injections = []) {
    const chunks = []; const byName = new Map(); let seq = 1
    const emit = (name, mode, data) => { const c = cpioEntry(name, mode, data, seq++); chunks.push(c); byName.set(name, { mode, data }) }
    for (const e of entries.values()) {
      if (e.type === '5') emit(e.name, S_IFDIR | (e.mode & 0o7777 || 0o755), Buffer.alloc(0))
      else if (e.type === '2') emit(e.name, S_IFLNK | 0o777, Buffer.from(e.link, 'utf8'))
      else if (e.type === '0') emit(e.name, S_IFREG | (e.mode & 0o7777 || 0o644), Buffer.from(e.data))
      else if (e.type === '1') { const t = entries.get(normName(e.link)); if (t && t.type === '0') emit(e.name, S_IFREG | (e.mode & 0o7777 || 0o644), Buffer.from(t.data)) }
    }
    for (const f of injections) emit(normName(f.name), S_IFREG | (f.mode ?? 0o644), Buffer.from(f.data, 'utf8'))
    chunks.push(cpioEntry('TRAILER!!!', 0, Buffer.alloc(0), 0))
    return Buffer.concat(chunks)
  } }
}

const INIT_SCRIPT = [
  '#!/bin/sh', 'export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin', 'export HOME=/tmp',
  'mount -t proc proc /proc 2>/dev/null', 'mount -t sysfs sysfs /sys 2>/dev/null', 'mount -t devtmpfs devtmpfs /dev 2>/dev/null', 'mount -t tmpfs tmpfs /tmp 2>/dev/null',
  'cd /workspace 2>/dev/null || cd /', 'if [ -f /input.json ]; then export CAIRNLINE_INPUT="$(cat /input.json)"; fi',
  'echo "__CAIRNLINE_BEGIN__"', '/bin/sh /worker.sh', 'code=$?', 'echo ""', 'echo "__CAIRNLINE_EXIT__:$code"', 'echo "__CAIRNLINE_END__"', 'sync', 'poweroff -f 2>/dev/null', 'while true; do sleep 1; done', '',
].join('\n')

export class QemuContainerBackend {
  constructor(options = {}) {
    this.runtimeDir = path.resolve(options.runtimeDir ?? process.env.CAIRNLINE_QEMU_RUNTIME_DIR ?? 'D:/dsh/cairnline-runtime')
    this.qemuExe = options.qemuExe ?? path.join(this.runtimeDir, 'qemu', 'qemu-system-x86_64.exe')
    this.kernelPath = options.kernelPath ?? path.join(this.runtimeDir, 'cache', 'vmlinuz-virt')
    this.rootfs = options.rootfs ?? path.join(this.runtimeDir, 'cache', 'alpine-minirootfs.tar.gz')
    this.memoryMb = Number.isFinite(options.memoryMb) ? options.memoryMb : 256
    this.timeoutMs = Number.isFinite(options.timeoutMs) ? options.timeoutMs : 60000
    this._cpio = null; this._status = null
  }
  status() {
    if (this._status) return this._status
    const checked = [this.qemuExe, this.kernelPath, this.rootfs].map((p) => ({ path: p, exists: fs.existsSync(p) }))
    const available = checked.every((c) => c.exists)
    this._status = available ? { available: true, blocked: false, code: null, runtime: 'qemu-microvm', version: 'QEMU 11.2 + Alpine 3.25 minirootfs', checked } : { available: false, blocked: true, code: QEMU_BLOCKED_CODE, runtime: null, reason: 'bundled QEMU/Alpine runtime assets missing', checked }
    return this._status
  }
  requireOrBlock() { const s = this.status(); if (!s.available) { const e = new Error(`QEMU microVM runtime blocked (${s.code})`); e.code = s.code; e.blocked = true; e.status = s; throw e } return s }
  /** Boot one ephemeral microVM and run worker.sh inside; returns parsed serial output. */
  run({ script, input = {}, worktreeFiles = [], timeoutMs = this.timeoutMs, memoryMb = this.memoryMb } = {}) {
    const status = this.requireOrBlock()
    if (typeof script !== 'string' || !script) throw new TypeError('QemuContainerBackend.run requires a worker script string')
    if (!this._cpio) this._cpio = minirootfsToCpio(this.rootfs)
    const injections = [{ name: 'init', mode: 0o755, data: INIT_SCRIPT }, { name: 'worker.sh', mode: 0o755, data: script.replace(/\r\n/g, '\n') }, { name: 'input.json', mode: 0o644, data: JSON.stringify(input) }, { name: 'workspace', mode: 0o755, data: '' }]
    for (const f of worktreeFiles ?? []) injections.push({ name: `workspace/${normName(f.name)}`, mode: f.mode ?? 0o644, data: f.data ?? '' })
    const initrd = zlib.gzipSync(this._cpio.toCpio(injections)); const initrdPath = path.join(os.tmpdir(), `cairnline-initrd-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.cpio.gz`); fs.writeFileSync(initrdPath, initrd)
    const args = ['-accel', 'tcg,thread=multi', '-m', String(memoryMb), '-smp', '1', '-nic', 'none', '-nographic', '-no-reboot', '-kernel', this.kernelPath, '-initrd', initrdPath, '-append', 'console=ttyS0 rdinit=/init quiet panic=-1']
    return new Promise((resolve, reject) => {
      const started = Date.now(); let child
      try { child = spawn(this.qemuExe, args, { cwd: path.dirname(this.qemuExe), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }) } catch (e) { try { fs.rmSync(initrdPath, { force: true }) } catch {} ; reject(e); return }
      let out = ''; let err = ''; let settled = false; let timedOut = false
      const done = (fn, value) => { if (settled) return; settled = true; clearTimeout(timer); try { fs.rmSync(initrdPath, { force: true }) } catch {} ; fn(value) }
      const timer = setTimeout(() => { timedOut = true; try { child.kill('SIGKILL') } catch {} }, timeoutMs)
      child.stdout.on('data', (c) => { out += c }); child.stderr.on('data', (c) => { err += c })
      child.on('error', (e) => { e.classification = 'permanent'; done(reject, e) })
      child.on('close', (code, signal) => {
        if (timedOut) { const e = new Error(`QEMU microVM timed out after ${timeoutMs}ms`); e.code = 'QEMU_TIMEOUT'; e.classification = 'transient'; e.raw = { stdout: out, stderr: err }; done(reject, e); return }
        const m = out.match(/__CAIRNLINE_BEGIN__\r?\n([\s\S]*?)\r?\n__CAIRNLINE_EXIT__:(\d+)\r?\n__CAIRNLINE_END__/)
        if (!m) { const e = new Error(`QEMU microVM produced no completion markers (qemu exit ${code}${signal ? `/${signal}` : ''}): ${(err || out).slice(-500)}`); e.code = 'QEMU_NO_MARKERS'; e.raw = { stdout: out, stderr: err, exitCode: code }; done(reject, e); return }
        done(resolve, { output: m[1], exitCode: Number(m[2]), qemuExitCode: code, raw: { stdout: out, stderr: err }, durationMs: Date.now() - started, runtime: status.runtime, version: status.version })
      })
    })
  }
}

export class QemuContainerWorkerAdapter {
  constructor(options = {}) {
    if (!options.backend) throw new TypeError('QemuContainerWorkerAdapter requires backend')
    if (typeof options.script !== 'string' || !options.script) throw new TypeError('QemuContainerWorkerAdapter requires script')
    this.backend = options.backend; this.script = options.script; this.id = options.id ?? 'qemu-container-worker'
    this.permanentOnNonZero = options.permanentOnNonZero === true
  }
  async run(input = {}) {
    const payload = { missionId: input.missionId ?? null, task: input.task ?? null, attempt: input.attempt ?? null, handoff: input.handoff ?? null }
    const r = await this.backend.run({ script: this.script, input: payload, timeoutMs: input.timeoutMs, memoryMb: input.memoryMb })
    if (r.exitCode !== 0) { const e = new Error(`QEMU worker script exited ${r.exitCode}: ${r.output.slice(-500)}`); e.code = 'QEMU_WORKER_NONZERO'; e.exitCode = r.exitCode; e.classification = this.permanentOnNonZero ? 'permanent' : 'transient'; throw e }
    const trimmed = r.output.trim(); let parsed = null; try { parsed = trimmed ? JSON.parse(trimmed) : null } catch {}
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && ('output' in parsed || 'handoff' in parsed || 'checkpoint' in parsed)) return { output: parsed.output ?? null, handoff: parsed.handoff ?? null, checkpoint: parsed.checkpoint ?? null, raw: r }
    return { output: parsed ?? (trimmed || null), handoff: null, checkpoint: null, raw: r }
  }
}
