// SPDX-License-Identifier: MIT
// M3 first non-DSH worker adapter (ADR-0035): run an external CLI process as
// one bounded attempt. Input JSON is passed both on stdin and in the
// CAIRNLINE_INPUT environment variable; stdout may be a JSON result envelope
// ({output, handoff, checkpoint}) or plain text output.

import { spawn } from 'node:child_process'

export class CliWorkerAdapter {
  /**
   * @param {{id?: string, command: string, args?: string[], cwd?: string, env?: Record<string,string>, timeoutMs?: number, inputEnv?: string, permanentOnNonZero?: boolean}} options
   */
  constructor(options = {}) {
    if (!options.command || typeof options.command !== 'string') throw new TypeError('CliWorkerAdapter requires command')
    this.id = options.id ?? 'cli-worker'
    this.command = options.command
    this.args = Array.isArray(options.args) ? options.args.map(String) : []
    this.cwd = options.cwd
    this.env = options.env ?? {}
    this.timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : 60_000
    this.inputEnv = options.inputEnv ?? 'CAIRNLINE_INPUT'
    this.permanentOnNonZero = options.permanentOnNonZero === true
    this.inheritEnv = options.inheritEnv === true
    this.envWhitelist = Array.isArray(options.envWhitelist) ? options.envWhitelist.map((k) => String(k).toUpperCase()) : ['PATH', 'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'TEMP', 'TMP', 'TMPDIR', 'USERPROFILE', 'HOME', 'HOMEDRIVE', 'HOMEPATH', 'OS']
    this.secretPattern = /KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|AUTH/i
  }

  /**
   * @param {{missionId?: string, task?: any, attempt?: any, handoff?: any}} input
   */
  run(input = {}) {
    const payload = JSON.stringify({
      missionId: input.missionId ?? null,
      task: input.task ?? null,
      attempt: input.attempt ?? null,
      handoff: input.handoff ?? null,
    })
    const env = {}
    // ADR-0054: never hand the entire host environment (API keys) to an
    // external CLI by default. Inherit only an allowlist; explicit this.env
    // entries are caller-owned. Even inheritEnv strips secret-looking host keys.
    if (this.inheritEnv) {
      for (const [key, value] of Object.entries(process.env)) if (!this.secretPattern.test(key) && value !== undefined) env[key] = value
    } else {
      for (const [key, value] of Object.entries(process.env)) {
        if (value !== undefined && this.envWhitelist.includes(key.toUpperCase())) env[key] = value
      }
    }
    Object.assign(env, this.env, { [this.inputEnv]: payload, CAIRNLINE_WORKER_ID: this.id })
    return new Promise((resolve, reject) => {
      let child
      try {
        child = spawn(this.command, this.args, { cwd: this.cwd, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
      } catch (error) {
        error.classification = error.classification ?? 'permanent'; reject(error); return
      }
      let stdout = ''; let stderr = ''; let settled = false; let timedOut = false
      const finish = (fn, value) => { if (settled) return; settled = true; clearTimeout(timer); fn(value) }
      const timer = setTimeout(() => { timedOut = true; try { child.kill('SIGKILL') } catch { /* ignore */ } }, this.timeoutMs)
      child.stdout.on('data', (chunk) => { stdout += chunk })
      child.stderr.on('data', (chunk) => { stderr += chunk })
      child.on('error', (error) => { error.classification = error.classification ?? 'permanent'; finish(reject, error) })
      child.on('close', (code, signal) => {
        if (timedOut) { const error = new Error(`CLI worker timed out after ${this.timeoutMs}ms`); error.code = 'CLI_TIMEOUT'; error.classification = 'transient'; finish(reject, error); return }
        if (code !== 0) {
          const error = new Error(`CLI worker exited with code ${code}${signal ? ` signal ${signal}` : ''}: ${stderr.trim().slice(-500)}`)
          error.code = 'CLI_EXIT_NONZERO'; error.exitCode = code; error.signal = signal ?? null; error.stderr = stderr
          error.classification = this.permanentOnNonZero ? 'permanent' : 'transient'
          finish(reject, error); return
        }
        const trimmed = stdout.trim(); let parsed = null
        try { parsed = trimmed ? JSON.parse(trimmed) : null } catch { /* plain text output */ }
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && ('output' in parsed || 'handoff' in parsed || 'checkpoint' in parsed)) {
          finish(resolve, { output: parsed.output ?? null, handoff: parsed.handoff ?? null, checkpoint: parsed.checkpoint ?? null, raw: { stdout, stderr, exitCode: code } })
          return
        }
        finish(resolve, { output: parsed !== null ? parsed : (trimmed || null), handoff: null, checkpoint: null, raw: { stdout, stderr, exitCode: code } })
      })
      try { child.stdin.end(payload) } catch { /* child may have exited */ }
    })
  }
}
