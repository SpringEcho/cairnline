// SPDX-License-Identifier: MIT
// M3 container backend capability probe and explicit blocked semantics
// (ADR-0036). This module never silently degrades to in-place execution:
// when no runtime is available it returns/throws a structured blocked result.
// Actual self-contained runtime bundling/container execution remains later.

import { spawnSync } from 'node:child_process'

export const CONTAINER_BLOCKED_CODE = 'CONTAINER_RUNTIME_UNAVAILABLE'

/**
 * Probe candidate container runtimes with `<command> --version`.
 * @param {{runner?: Function, candidates?: string[], env?: Record<string,string>, timeoutMs?: number}} [options]
 */
export function probeContainerRuntime(options = {}) {
  const runner = typeof options.runner === 'function' ? options.runner : spawnSync
  const candidates = Array.isArray(options.candidates) && options.candidates.length ? options.candidates.map(String) : ['docker', 'podman']
  const timeout = Number.isFinite(options.timeoutMs) ? options.timeoutMs : 5000
  const checked = []
  for (const command of candidates) {
    if (!/^[A-Za-z0-9._/-]+$/.test(command)) { checked.push({ command, status: null, error: 'INVALID_COMMAND' }); continue }
    try {
      const result = runner(command, ['--version'], { encoding: 'utf8', windowsHide: true, timeout, env: options.env })
      const stdout = typeof result?.stdout === 'string' ? result.stdout.trim() : ''
      if (result?.status === 0 && stdout) {
        return { available: true, runtime: command, version: stdout, checked, code: null, blocked: false }
      }
      checked.push({ command, status: result?.status ?? null, error: result?.error?.code ?? null })
    } catch (error) {
      checked.push({ command, status: null, error: error?.code ?? error?.message ?? 'PROBE_FAILED' })
    }
  }
  return { available: false, runtime: null, version: null, checked, code: CONTAINER_BLOCKED_CODE, blocked: true, reason: 'no container runtime executable found; refusing silent in-place fallback' }
}

export class ContainerBackend {
  /**
   * @param {{candidates?: string[], runner?: Function, env?: Record<string,string>, image?: string|null, required?: boolean, timeoutMs?: number}} [options]
   */
  constructor(options = {}) {
    this.options = { ...options }
    this.image = options.image ?? null
    this.required = options.required === true
    this._status = null
  }

  /** Cached capability status; includes explicit blocked/code/reason when unavailable. */
  status() {
    if (!this._status) {
      const probe = probeContainerRuntime(this.options)
      this._status = { ...probe, image: this.image, required: this.required }
    }
    return this._status
  }

  /** Returns status when available; throws structured CONTAINER_RUNTIME_UNAVAILABLE when blocked. */
  requireOrBlock() {
    const status = this.status()
    if (!status.available) {
      const error = new Error(`container backend blocked (${CONTAINER_BLOCKED_CODE}): ${status.reason}`)
      error.code = CONTAINER_BLOCKED_CODE
      error.blocked = true
      error.status = status
      throw error
    }
    return status
  }
}
