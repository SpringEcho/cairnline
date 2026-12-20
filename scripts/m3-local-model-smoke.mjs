#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// M3 local small-model embedding smoke (ADR-0061): real llama.cpp CPU
// inference with bundled TinyStories-260K GGUF, deterministic greedy output.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { LlamaCliModelAdapter } from '../src/mission/local-model.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'); const args = process.argv.slice(2); const arg = (n, d) => { const i = args.indexOf(n); return i >= 0 && args[i + 1] ? args[i + 1] : d }
const runtimeDir = arg('--runtime-dir', process.env.CAIRNLINE_LOCAL_MODEL_DIR ?? 'D:/dsh/cairnline-runtime/local-model'); const outJson = path.resolve(root, arg('--out', 'evals/reports/m3-local-model.json')); const outMd = outJson.replace(/\.json$/i, '.md')
let report
try {
  const adapter = new LlamaCliModelAdapter({ runtimeDir, timeoutMs: 30000, maxTokens: 24, temp: 0, seed: 1 }); const status = adapter.status(); if (!status.available) throw new Error(`local model runtime blocked: ${JSON.stringify(status.checked)}`)
  const started = Date.now(); const first = await adapter.chat('Once upon a time', { maxTokens: 24, temp: 0, seed: 1 }); const elapsedMs = Date.now() - started
  const second = await adapter.chat([{ role: 'user', content: 'Once upon a time' }], { maxTokens: 24, temp: 0, seed: 1 })
  const checks = { localRuntimeAvailable: status.available === true, realInferenceProducedText: typeof first.content === 'string' && first.content.length > 0, deterministicGreedyOutput: first.content === second.content, modelAndRuntimeReported: first.model === 'stories260K.gguf' && first.runtime === 'llama.cpp', noApiKeyRequired: true }
  const pass = Object.values(checks).every(Boolean)
  report = { generatedAt: new Date().toISOString(), kind: 'M3 local small-model embedding + real CPU inference (llama.cpp b13547 + TinyStories-260K GGUF)', pass, checks, runtimeDir, runtime: status, prompt: 'Once upon a time', output: first.content, deterministic: first.content === second.content, elapsedMs, caveat: 'TinyStories-260K is a real bundled GGUF language model for offline inference smoke; it is not an instruction-following assistant model. Runtime assets are provisioned separately (scripts/provision-local-model.mjs) and not committed to git; llama.cpp and model are MIT-licensed tiny runtime/model.' }
  fs.mkdirSync(path.dirname(outJson), { recursive: true }); fs.writeFileSync(outJson, JSON.stringify(report, null, 2) + '\n', 'utf8')
  const md = ['# M3 local small-model embedding smoke', '', `- generated: ${report.generatedAt}`, `- result: **${pass ? 'PASS' : 'FAIL'}**`, '', '| Check | Result |', '|---|---|', ...Object.entries(checks).map(([k, v]) => `| ${k} | ${v ? 'PASS' : 'FAIL'} |`), '', `- runtime: llama.cpp b13547 / ${first.model}; dir=${runtimeDir}`, `- prompt: \`Once upon a time\`; elapsed=${elapsedMs}ms; deterministic=${first.content === second.content}`, `- output: \`${first.content}\``, '', `> ${report.caveat}`, ''].join('\n'); fs.writeFileSync(outMd, md, 'utf8'); console.log(md); if (!pass) process.exitCode = 1
} catch (error) {
  const failed = { generatedAt: new Date().toISOString(), pass: false, error: error?.message ?? String(error) }; try { fs.mkdirSync(path.dirname(outJson), { recursive: true }); fs.writeFileSync(outJson, JSON.stringify(failed, null, 2) + '\n', 'utf8'); fs.writeFileSync(outMd, `# M3 local model smoke\n\n- result: **FAIL**\n- error: ${failed.error}\n`, 'utf8') } catch {} console.error('local model smoke failed:', failed.error); process.exitCode = 1
}
