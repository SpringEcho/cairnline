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

/**
 * Resolve + verify the plugin's default QEMU isolation runtime.
 * Order: config.runtimeDir -> CAIRNLINE_QEMU_RUNTIME_DIR -> <dataDir>/runtime/qemu-container.
 * Missing/invalid runtime is an explicit blocked status; no silent downgrade.
 */
export function createQemuIsolation(options = {}) {
  const dataDir = path.resolve(options.dataDir ?? '.'); const config = options.config ?? {}; const env = options.env ?? process.env
  const mode = config.mode === 'worktree' && config.allowWorktreeFallback === true ? 'worktree' : 'container'
  const runtimeDir = path.resolve(config.runtimeDir || env.CAIRNLINE_QEMU_RUNTIME_DIR || path.join(dataDir, 'runtime', 'qemu-container'))
  const backend = new QemuContainerBackend({ runtimeDir, memoryMb: config.memoryMb, timeoutMs: config.timeoutMs })
  let status = backend.status(); let bundle = null
  const manifestPath = path.join(runtimeDir, 'manifest.json')
  if (status.available && fs.existsSync(manifestPath)) {
    bundle = verifyQemuBundle(runtimeDir)
    if (!bundle.ok) { status = { available: false, blocked: true, code: 'QEMU_BUNDLE_INVALID', runtime: null, reason: 'runtime bundle verification failed', errors: bundle.errors, checked: status.checked }; backend._status = status }
  }
  const blockedReason = mode === 'container' && !status.available ? (status.code || QEMU_BLOCKED_CODE) : null
  return { mode, runtimeDir, backend, status, bundle, blocked: Boolean(blockedReason), blockedReason, worktreeFallbackAllowed: config.allowWorktreeFallback === true,
    requireContainer() { if (mode === 'container') backend.requireOrBlock(); return backend },
    createWorker({ worktreeManager, script, id } = {}) { if (mode === 'container') backend.requireOrBlock(); if (!worktreeManager) throw new TypeError('createWorker requires worktreeManager'); return new QemuWorktreeWorkerAdapter({ backend, script, worktreeManager, id }) } }
}

/** Collect UTF-8 text worktree files for injection into /workspace (skips .git/node_modules). */
export function collectWorktreeFiles(rootDir, options = {}) {
  const root = path.resolve(rootDir); const maxBytes = Number.isFinite(options.maxBytes) ? options.maxBytes : 1024 * 1024; const out = []
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === '.git' || entry.name === 'node_modules') continue
      const full = path.join(dir, entry.name); const stat = fs.lstatSync(full)
      if (stat.isSymbolicLink()) continue
      if (stat.isDirectory()) { walk(full); continue }
      if (!stat.isFile() || stat.size > maxBytes) continue
      const buf = fs.readFileSync(full); if (buf.includes(0)) continue // text files only
      out.push({ name: path.relative(root, full).replace(/\\/g, '/'), data: buf.toString('utf8'), mode: stat.mode & 0o777 })
    }
  }
  walk(root); return out
}

/** Apply guest-returned files back into a host worktree; rejects traversal/absolute paths. */
export function applyWorktreeFiles(rootDir, files) {
  const root = path.resolve(rootDir); const written = []
  if (!files || typeof files !== 'object' || Array.isArray(files)) throw new TypeError('files must be an object map name -> content')
  for (const [name, content] of Object.entries(files)) {
    const rel = String(name).replace(/\\/g, '/'); if (!rel || rel.startsWith('/') || rel.split('/').includes('..') || rel.split('/').includes('.git')) { const e = new Error(`unsafe worktree file path: ${name}`); e.code = 'UNSAFE_WORKTREE_PATH'; throw e }
    const target = path.resolve(root, rel); if (!target.startsWith(root + path.sep)) { const e = new Error(`unsafe worktree file path: ${name}`); e.code = 'UNSAFE_WORKTREE_PATH'; throw e }
    fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(target, typeof content === 'string' ? content : JSON.stringify(content), 'utf8'); written.push(rel)
  }
  return written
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
    const ensureParentDirs = (name) => {
      const parts = normName(name).split('/'); parts.pop(); let cur = ''
      for (const part of parts) { cur = cur ? `${cur}/${part}` : part; if (!byName.has(cur)) emit(cur, S_IFDIR | 0o755, Buffer.alloc(0)) }
    }
    for (const f of injections) {
      const name = normName(f.name)
      if (f.type === 'dir') { if (!byName.has(name)) emit(name, S_IFDIR | 0o755, Buffer.alloc(0)); continue }
      ensureParentDirs(name); emit(name, S_IFREG | (f.mode ?? 0o644), Buffer.from(f.data, 'utf8'))
    }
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
    const injections = [{ name: 'init', mode: 0o755, data: INIT_SCRIPT }, { name: 'worker.sh', mode: 0o755, data: script.replace(/\r\n/g, '\n') }, { name: 'input.json', mode: 0o644, data: JSON.stringify(input) }, { name: 'workspace', type: 'dir' }]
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
    this.syncWorktree = options.syncWorktree === true
  }
  async run(input = {}) {
    const payload = { missionId: input.missionId ?? null, task: input.task ?? null, attempt: input.attempt ?? null, handoff: input.handoff ?? null }
    const worktreeFiles = input.worktreePath && fs.existsSync(input.worktreePath) ? collectWorktreeFiles(input.worktreePath) : []
    const r = await this.backend.run({ script: this.script, input: payload, worktreeFiles, timeoutMs: input.timeoutMs, memoryMb: input.memoryMb })
    if (r.exitCode !== 0) { const e = new Error(`QEMU worker script exited ${r.exitCode}: ${r.output.slice(-500)}`); e.code = 'QEMU_WORKER_NONZERO'; e.exitCode = r.exitCode; e.classification = this.permanentOnNonZero ? 'permanent' : 'transient'; throw e }
    const trimmed = r.output.trim(); let parsed = null; try { parsed = trimmed ? JSON.parse(trimmed) : null } catch {}
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && ('output' in parsed || 'handoff' in parsed || 'checkpoint' in parsed || 'files' in parsed)) {
      const files = parsed.files && typeof parsed.files === 'object' ? parsed.files : null
      if (files && this.syncWorktree && input.worktreePath) applyWorktreeFiles(input.worktreePath, files)
      return { output: parsed.output ?? null, handoff: parsed.handoff ?? null, checkpoint: parsed.checkpoint ?? null, files, raw: r }
    }
    return { output: parsed ?? (trimmed || null), handoff: null, checkpoint: null, raw: r }
  }
}

/**
 * Bridges per-attempt worktrees with the QEMU microVM container worker:
 * create worktree -> inject snapshot -> run guest -> sync returned files ->
 * commit host worktree branch -> return {output:{...,branch,commit}} so
 * MissionDriver.runParallel({mergeQueue}) can auto-enqueue the branch.
 */
export class QemuWorktreeWorkerAdapter {
  constructor(options = {}) {
    if (!options.backend) throw new TypeError('QemuWorktreeWorkerAdapter requires backend')
    if (typeof options.script !== 'string' || !options.script) throw new TypeError('QemuWorktreeWorkerAdapter requires script')
    if (!options.worktreeManager || typeof options.worktreeManager.create !== 'function' || typeof options.worktreeManager.commitWorktree !== 'function') throw new TypeError('QemuWorktreeWorkerAdapter requires worktreeManager')
    this.backend = options.backend; this.script = options.script; this.worktreeManager = options.worktreeManager
    this.baseRef = options.baseRef ?? 'HEAD'; this.id = options.id ?? 'qemu-worktree-worker'
  }
  async run(input = {}) {
    const taskId = String(input.task?.id ?? 'task'); const attemptId = String(input.attempt?.id ?? `${taskId}-${Date.now()}`)
    const wt = this.worktreeManager.create({ taskId, attemptId, baseRef: this.baseRef })
    const inner = new QemuContainerWorkerAdapter({ backend: this.backend, script: this.script, syncWorktree: true })
    const result = await inner.run({ worktreePath: wt.path, task: { id: taskId, goal: input.task?.goal ?? '' }, attempt: { id: attemptId, epoch: input.attempt?.epoch ?? null }, missionId: input.missionId, handoff: input.handoff })
    const committed = this.worktreeManager.commitWorktree(wt.path, `qemu container ${taskId}`)
    const output = result.output && typeof result.output === 'object' && !Array.isArray(result.output) ? { ...result.output } : { value: result.output }
    output.branch = committed.branch; output.commit = committed.commit; output.worktreePath = wt.path
    return { output, handoff: result.handoff, checkpoint: result.checkpoint }
  }
}
