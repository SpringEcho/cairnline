#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Provision the default bundled neural embedding model (ADR-0073):
// multilingual-e5-small (MIT) INT8 ONNX + HuggingFace tokenizer files.
// SHA-256 pinned; offline at runtime; assets not committed to git.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawnSync } from 'node:child_process'

const args = process.argv.slice(2); const arg = (n, d) => { const i = args.indexOf(n); return i >= 0 && args[i + 1] ? args[i + 1] : d }
const dshHome = process.env.DSH_HOME || path.join(os.homedir(), '.dsh'); const dir = path.resolve(arg('--runtime-dir', process.env.CAIRNLINE_EMBEDDING_MODEL_DIR ?? path.join(dshHome, 'cairnline', 'runtime', 'embedding-model', 'e5-small'))); fs.mkdirSync(dir, { recursive: true })
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex'); const base = 'https://huggingface.co/Xenova/multilingual-e5-small/resolve/main'
const files = [
  { file: 'model_quantized.onnx', url: `${base}/onnx/model_quantized.onnx`, sha256: 'f80102d3f2a1229f387d3c81909990d8945513e347b0eab049f7de3c6f98c193' },
  { file: 'tokenizer.json', url: `${base}/tokenizer.json`, sha256: '0b44a9d7b51c3c62626640cda0e2c2f70fdacdc25bbbd68038369d14ebdf4c39', size: 17082730 },
  { file: 'tokenizer_config.json', url: `${base}/tokenizer_config.json`, sha256: 'a1d6bc8734a6f635dc158508bef000f8e2e5a759c7d92f984b2c86e5ff53425b' },
  { file: 'config.json', url: `${base}/config.json`, sha256: 'cb99455288675345e1a4f411438d5d0adbba5fbd3a67ea4fb03c015433b996c1' },
]
for (const f of files) { const target = path.join(dir, f.file); if (fs.existsSync(target) && sha(target) === f.sha256) { console.log(`[ok] cached ${f.file}`); continue } console.log(`[download] ${f.file}`); const r = spawnSync('curl.exe', ['-L', '--retry', '3', '--max-time', '1800', '-sS', '-o', target, f.url], { stdio: 'inherit', env: process.env, windowsHide: true }); if (r.status !== 0) throw new Error(`download failed: ${f.file} (curl ${r.status})`); const actual = sha(target); if (actual !== f.sha256) throw new Error(`sha256 mismatch for ${f.file}: expected ${f.sha256}, got ${actual}`); console.log(`[ok] ${f.file} sha256 verified`) }
const manifest = { format: 'cairnline-embedding-model-v1', provisionedAt: new Date().toISOString(), model: 'intfloat/multilingual-e5-small (Xenova ONNX export)', dimensions: 384, quantized: 'INT8/quantized ONNX', runtime: 'onnxruntime-node 1.31.1 + @huggingface/tokenizers 0.2.0', license: 'MIT', source: 'https://huggingface.co/Xenova/multilingual-e5-small', assets: Object.fromEntries(files.map((f) => [f.file, f.sha256])), notes: 'E5 prefixes: query: for queries, passage: for passages; mean pooling + L2 normalize.' }
fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8'); console.log(`embedding model ready at ${dir}`)
