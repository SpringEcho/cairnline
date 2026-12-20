// SPDX-License-Identifier: MIT
// M3 local small-model runtime adapter (ADR-0061): runs a bundled llama.cpp
// CPU binary with a tiny local GGUF model (no network, no API key). The
// runtime dir is provisioned by scripts/provision-local-model.mjs; callers
// can also inject spawnImpl for deterministic tests.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

export const LOCAL_MODEL_BLOCKED_CODE = 'LOCAL_MODEL_UNAVAILABLE'

export class LlamaCliModelAdapter {
  /**
   * @param {{runtimeDir?: string, executable?: string, modelPath?: string, threads?: number, timeoutMs?: number, maxTokens?: number, temp?: number, seed?: number, spawnImpl?: Function}} options
   */
  constructor(options = {}) {
    const dshHome = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
    this.runtimeDir = path.resolve(options.runtimeDir ?? process.env.CAIRNLINE_LOCAL_MODEL_DIR ?? path.join(dshHome, 'cairnline', 'runtime', 'local-model'))
    this.executable = options.executable ?? path.join(this.runtimeDir, 'llama', 'llama-cli.exe')
    this.modelPath = options.modelPath ?? path.join(this.runtimeDir, 'stories260K.gguf')
    this.threads = Number.isFinite(options.threads) ? options.threads : 2
    this.timeoutMs = Number.isFinite(options.timeoutMs) ? options.timeoutMs : 30000
    this.maxTokens = Number.isFinite(options.maxTokens) ? options.maxTokens : 24
    this.temp = Number.isFinite(options.temp) ? options.temp : 0
    this.seed = Number.isFinite(options.seed) ? options.seed : 1
    this.spawnImpl = typeof options.spawnImpl === 'function' ? options.spawnImpl : spawnSync
    this._status = null
  }
  status() {
    if (this._status) return this._status
    const checked = [this.executable, this.modelPath].map((p) => ({ path: p, exists: fs.existsSync(p) }))
    const available = checked.every((c) => c.exists)
    this._status = available ? { available: true, blocked: false, code: null, runtime: 'llama.cpp', model: path.basename(this.modelPath), checked } : { available: false, blocked: true, code: LOCAL_MODEL_BLOCKED_CODE, runtime: null, reason: 'local llama.cpp binary or GGUF model missing', checked }
    return this._status
  }
  requireOrBlock() { const s = this.status(); if (!s.available) { const e = new Error(`local model blocked (${s.code})`); e.code = s.code; e.blocked = true; e.status = s; throw e } return s }
  /**
   * @param {Array<{role?:string,content:string}>|string} messages
   * @param {{maxTokens?:number, temp?:number, seed?:number, timeoutMs?:number}} [options]
   */
  async chat(messages, options = {}) {
    const status = this.requireOrBlock()
    const list = Array.isArray(messages) ? messages : [{ role: 'user', content: String(messages ?? '') }]
    const prompt = list.length === 1 ? String(list[0].content ?? '') : list.map((m) => `${m.role ?? 'user'}: ${m.content ?? ''}`).join('\n')
    if (!prompt) throw new TypeError('Local model prompt must not be empty')
    const maxTokens = Number.isFinite(options.maxTokens) ? options.maxTokens : this.maxTokens; const temp = Number.isFinite(options.temp) ? options.temp : this.temp; const seed = Number.isFinite(options.seed) ? options.seed : this.seed; const timeout = Number.isFinite(options.timeoutMs) ? options.timeoutMs : this.timeoutMs
    const args = ['-m', this.modelPath, '-p', prompt, '-n', String(maxTokens), '--temp', String(temp), '--seed', String(seed), '-t', String(this.threads), '--log-disable', '--no-display-prompt', '--single-turn']
    const result = this.spawnImpl(this.executable, args, { encoding: 'utf8', timeout, windowsHide: true, maxBuffer: 4 * 1024 * 1024 })
    if (!result || result.error || result.status !== 0) { const e = new Error(`local llama.cpp inference failed: ${result?.error?.message ?? (result?.stderr || result?.stdout || '').slice(-300)}`); e.code = result?.error?.code === 'ETIMEDOUT' ? 'LOCAL_MODEL_TIMEOUT' : 'LOCAL_MODEL_FAILED'; e.classification = 'transient'; throw e }
    const out = String(result.stdout ?? '').replace(/\r\n/g, '\n')
    let content = ''
    const marker = `> ${prompt}`
    const at = out.lastIndexOf(marker)
    if (at >= 0) {
      let rest = out.slice(at + marker.length).replace(/^\n+/, '')
      const end = rest.search(/(?:^|\n\n)\[ Prompt:/)
      if (end >= 0) rest = rest.slice(0, end)
      content = rest.trim()
    } else {
      content = out.split('\n').filter((line) => !/^(Loading model|▄|█|▀|build\s*:|model\s*:|ftype\s*:|modalities\s*:|available commands:|> |\/|Exiting|\[ Prompt:)/.test(line) && line.trim()).join('\n').trim()
    }
    if (!content) { const e = new Error('local model produced no content'); e.code = 'LOCAL_MODEL_EMPTY'; throw e }
    return { content, model: status.model, runtime: status.runtime, usage: null, raw: { exitCode: result.status } }
  }
}

/** Resolve the plugin's local-model runtime (default <dataDir>/runtime/local-model). */
export function createLocalModelRuntime(options = {}) {
  const dataDir = path.resolve(options.dataDir ?? '.'); const config = options.config ?? {}; const env = options.env ?? process.env
  const runtimeDir = path.resolve(config.runtimeDir || env.CAIRNLINE_LOCAL_MODEL_DIR || path.join(dataDir, 'runtime', 'local-model'))
  const adapter = new LlamaCliModelAdapter({ runtimeDir, timeoutMs: config.timeoutMs, maxTokens: config.maxTokens, temp: config.temp, seed: config.seed })
  return { runtimeDir, adapter, status: adapter.status() }
}
