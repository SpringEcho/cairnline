#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Provision the local small-model runtime outside git (ADR-0061): llama.cpp
// b13547 Windows CPU binaries (MIT) + TinyStories-260K GGUF (MIT, ggml-org).
// SHA-256 pinned; uses Windows curl.exe + bsdtar (tar.exe).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawnSync } from 'node:child_process'

const args = process.argv.slice(2); const arg = (n, d) => { const i = args.indexOf(n); return i >= 0 && args[i + 1] ? args[i + 1] : d }
const runtimeDir = path.resolve(arg('--runtime-dir', process.env.CAIRNLINE_LOCAL_MODEL_DIR ?? path.join(os.homedir(), '.dsh', 'cairnline', 'runtime', 'local-model'))); fs.mkdirSync(runtimeDir, { recursive: true })
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex')
const assets = [
  { key: 'llama-win-cpu-x64.zip', out: path.join(runtimeDir, 'llama-win-cpu-x64.zip'), url: 'https://github.com/ggml-org/llama.cpp/releases/download/b13547/llama-b13547-bin-win-cpu-x64.zip', sha256: '7329563060509840fcfcb8ff527b4f2e446464c8cdc309c338343000444ec77a' },
  { key: 'stories260K.gguf', out: path.join(runtimeDir, 'stories260K.gguf'), url: 'https://huggingface.co/ggml-org/models/resolve/main/tinyllamas/stories260K.gguf', sha256: '270cba1bd5109f42d03350f60406024560464db173c0e387d91f0426d3bd256d' },
]
for (const a of assets) {
  if (fs.existsSync(a.out) && sha(a.out) === a.sha256) { console.log(`[ok] cached ${a.key}`); continue }
  console.log(`[download] ${a.key} <- ${a.url}`)
  const r = spawnSync('curl.exe', ['-L', '--retry', '3', '--max-time', '900', '-sS', '-o', a.out, a.url], { stdio: 'inherit', env: process.env, windowsHide: true })
  if (r.status !== 0) throw new Error(`download failed: ${a.key} (curl exit ${r.status})`)
  const actual = sha(a.out); if (actual !== a.sha256) throw new Error(`sha256 mismatch for ${a.key}: expected ${a.sha256}, got ${actual}`)
  console.log(`[ok] ${a.key} sha256 verified`)
}
const exe = path.join(runtimeDir, 'llama', 'llama-cli.exe')
if (!fs.existsSync(exe)) { console.log('[extract] llama-win-cpu-x64.zip -> llama/'); fs.mkdirSync(path.join(runtimeDir, 'llama'), { recursive: true }); const r = spawnSync('tar.exe', ['-xf', assets[0].out, '-C', path.join(runtimeDir, 'llama')], { stdio: 'inherit', windowsHide: true }); if (r.status !== 0 || !fs.existsSync(exe)) throw new Error('extract llama.cpp binaries failed') }
const manifest = { format: 'cairnline-local-model-runtime-v1', provisionedAt: new Date().toISOString(), runtime: 'llama.cpp b13547 win-cpu-x64', model: 'TinyStories-260K', assets: { 'llama-win-cpu-x64.zip': assets[0].sha256, 'stories260K.gguf': assets[1].sha256 }, executable: 'llama/llama-cli.exe', modelPath: 'stories260K.gguf' }
fs.writeFileSync(path.join(runtimeDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8')
console.log(`local model runtime ready at ${runtimeDir}`); console.log(`Set CAIRNLINE_LOCAL_MODEL_DIR=${runtimeDir}`)
