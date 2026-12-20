// SPDX-License-Identifier: MIT
// M3 container worker adapter (ADR-0052): runs one bounded attempt inside a
// container via the detected runtime. Requires ContainerBackend.requireOrBlock
// first (never silently falls back to host/in-place execution). This is the
// execution adapter; a self-contained runtime/image bundle remains a packaging
// prerequisite tracked by M3 exit criteria.

import path from 'node:path'
import { spawn as defaultSpawn } from 'node:child_process'

export class ContainerWorkerAdapter {
  /**
   * @param {{backend: any, image: string, runtime?: string|null, network?: string, readOnlyRoot?: boolean, memoryMb?: number|null, cpus?: number|null, pidsLimit?: number|null, tmpfs?: string[], mounts?: Array<{source:string,target:string,readOnly?:boolean}>, extraArgs?: string[], timeoutMs?: number, permanentOnNonZero?: boolean, spawnImpl?: Function}} options
   */
  constructor(options = {}) {
    if (!options.backend) throw new TypeError('ContainerWorkerAdapter requires backend')
    if (!options.image || typeof options.image !== 'string') throw new TypeError('ContainerWorkerAdapter requires image')
    this.backend = options.backend
    this.image = options.image
    this.runtime = options.runtime ?? null
    this.network = options.network ?? 'none'
    this.readOnlyRoot = options.readOnlyRoot !== false
    this.memoryMb = Number.isFinite(options.memoryMb) ? options.memoryMb : null
    this.cpus = Number.isFinite(options.cpus) ? options.cpus : null
    this.pidsLimit = Number.isFinite(options.pidsLimit) ? options.pidsLimit : null
    this.tmpfs = Array.isArray(options.tmpfs) ? options.tmpfs : ['/tmp']
    this.mounts = Array.isArray(options.mounts) ? options.mounts : []
    this.extraArgs = Array.isArray(options.extraArgs) ? options.extraArgs.map(String) : []
    this.timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : 60_000
    this.permanentOnNonZero = options.permanentOnNonZero === true
    this.spawnImpl = typeof options.spawnImpl === 'function' ? options.spawnImpl : defaultSpawn
    this.id = options.id ?? 'container-worker'
  }

  /** Build the runtime argv for one attempt (exported for audit/tests via adapter.buildArgs). */
  buildArgs(input = {}, runtime = 'docker') {
    const args = ['run', '--rm', '-i', '--network', this.network]
    if (this.readOnlyRoot) args.push('--read-only')
    if (this.memoryMb !== null) args.push('--memory', `${this.memoryMb}m`)
    if (this.cpus !== null) args.push('--cpus', String(this.cpus))
    if (this.pidsLimit !== null) args.push('--pids-limit', String(this.pidsLimit))
    args.push('--security-opt', 'no-new-privileges')
    for (const t of this.tmpfs) args.push('--tmpfs', String(t))
    const mounts = [...this.mounts]
    if (input?.worktreePath) mounts.push({ source: input.worktreePath, target: '/workspace', readOnly: false })
    for (const m of mounts) args.push('--volume', `${path.resolve(m.source)}:${m.target}${m.readOnly ? ':ro' : ''}`)
    args.push('--workdir', '/workspace')
    args.push(...this.extraArgs, this.image)
    return { runtime, args }
  }

  async run(input = {}) {
    const status = this.backend.requireOrBlock() // throws structured CONTAINER_RUNTIME_UNAVAILABLE when blocked
    const runtime = this.runtime ?? status.runtime
    if (!runtime) throw new TypeError('ContainerWorkerAdapter could not determine runtime')
    const { args } = this.buildArgs(input, runtime)
    const payload = JSON.stringify({ missionId: input.missionId ?? null, task: input.task ?? null, attempt: input.attempt ?? null, handoff: input.handoff ?? null })
    return new Promise((resolve, reject) => {
      let child
      try { child = this.spawnImpl(runtime, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true }) } catch (error) { error.classification = error.classification ?? 'permanent'; reject(error); return }
      let stdout = ''; let stderr = ''; let settled = false; let timedOut = false
      const finish = (fn, value) => { if (settled) return; settled = true; clearTimeout(timer); fn(value) }
      const timer = setTimeout(() => { timedOut = true; try { child.kill('SIGKILL') } catch { /* ignore */ } }, this.timeoutMs)
      child.stdout?.on('data', (c) => { stdout += c }); child.stderr?.on('data', (c) => { stderr += c })
      child.on('error', (error) => { error.classification = error.classification ?? 'permanent'; finish(reject, error) })
      child.on('close', (code, signal) => {
        if (timedOut) { const e = new Error(`container worker timed out after ${this.timeoutMs}ms`); e.code = 'CONTAINER_TIMEOUT'; e.classification = 'transient'; finish(reject, e); return }
        if (code !== 0) { const e = new Error(`container worker exited with code ${code}${signal ? ` signal ${signal}` : ''}: ${stderr.trim().slice(-500)}`); e.code = 'CONTAINER_EXIT_NONZERO'; e.exitCode = code; e.signal = signal ?? null; e.stderr = stderr; e.classification = this.permanentOnNonZero ? 'permanent' : 'transient'; finish(reject, e); return }
        const trimmed = stdout.trim(); let parsed = null
        try { parsed = trimmed ? JSON.parse(trimmed) : null } catch { /* plain text */ }
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && ('output' in parsed || 'handoff' in parsed || 'checkpoint' in parsed)) { finish(resolve, { output: parsed.output ?? null, handoff: parsed.handoff ?? null, checkpoint: parsed.checkpoint ?? null, raw: { stdout, stderr, exitCode: code, runtime, args } }); return }
        finish(resolve, { output: parsed !== null ? parsed : (trimmed || null), handoff: null, checkpoint: null, raw: { stdout, stderr, exitCode: code, runtime, args } })
      })
      try { child.stdin?.end(payload) } catch { /* child may have exited */ }
    })
  }
}
