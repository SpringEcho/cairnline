// SPDX-License-Identifier: MIT
// ADR-0092: built-in sensitive-file guard — .env/private keys/cloud credentials
// require explicit approval (default 'ask') before file tools or shell commands touch them.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PolicyEngine } from '../src/policy/engine.js'
import { classifySensitivePath, findSensitiveFileAccess } from '../src/policy/sensitive-files.js'
import { apply } from '../src/index.js'

class FakeCtx {
  constructor() { this.listeners = new Map(); this.effects = []; this.tools = { registered: [], register: (tool) => { this.tools.registered.push(tool); return () => {} }, getAll() { return this.tools.registered } } }
  effect(fn) { const d = fn(); if (typeof d === 'function') this.effects.push(d); return d }
  dispose() { for (const d of this.effects.splice(0).reverse()) { try { d() } catch {} } }
  on(event, fn) { if (!this.listeners.has(event)) this.listeners.set(event, []); this.listeners.get(event).push(fn); return () => {} }
  get() { return undefined }
}

test('classifySensitivePath recognises dotenv variants, private keys and cloud credentials; allows examples and ordinary code', () => {
  const sensitive = ['.env', './.env', '.env.local', 'config/.env.production', 'C:\\proj\\.env', 'C:\\Users\\x\\.ssh\\id_rsa', 'keys/id_ed25519', 'C:\\Users\\x\\.aws\\credentials', 'certs/server.pem', 'tls.key', '.npmrc', '.netrc', '.git-credentials', '.pypirc', '.pgpass', 'a/b/.docker/config.json', '.kube/config']
  for (const p of sensitive) assert.ok(classifySensitivePath(p), `expected sensitive: ${p}`)
  assert.equal(classifySensitivePath('.env')?.category, 'dotenv')
  const safe = ['.env.example', '.env.sample', '.env.template', '.env.dist', 'src/env.js', '.environment', 'README.md', 'package.json', 'id_rsa.pub', 'src/config/env.ts', '.eslintrc.json']
  for (const p of safe) assert.equal(classifySensitivePath(p), null, `expected not sensitive: ${p}`)
  assert.equal(classifySensitivePath('.env', { allow: ['.env'] }), null)
})

test('findSensitiveFileAccess covers read/write/edit/grep/apply_patch paths and shell commands', () => {
  assert.equal(findSensitiveFileAccess('read', { file_path: '.env' })[0].category, 'dotenv')
  assert.ok(findSensitiveFileAccess('read', { path: 'C:\\proj\\config\\.env.local' }).length === 1)
  assert.ok(findSensitiveFileAccess('write', { file_path: 'secret.txt', content: 'x' }).length === 0)
  assert.ok(findSensitiveFileAccess('write', { file_path: '.env', content: 'X=1' }).length === 1)
  assert.ok(findSensitiveFileAccess('edit', { file_path: '.ssh/id_rsa' }).length === 1)
  assert.ok(findSensitiveFileAccess('grep', { path: '.env', pattern: 'TOKEN' }).length === 1)
  assert.ok(findSensitiveFileAccess('apply_patch', { patch: '*** Begin Patch\n*** Update File: .env\n@@\n-A=1\n+A=2\n*** End Patch' }).length === 1)
  assert.ok(findSensitiveFileAccess('pwsh', { command: 'Get-Content .env | Set-Content secret.txt' }).length === 1)
  assert.ok(findSensitiveFileAccess('pwsh', { command: "Copy-Item -Path 'C:\\proj\\.aws\\credentials' -Destination out.txt" }).length === 1)
  assert.ok(findSensitiveFileAccess('bash', { command: 'cat .env > secret.txt' }).length === 1)
  assert.ok(findSensitiveFileAccess('pwsh', { command: 'node check.mjs' }).length === 0)
  assert.ok(findSensitiveFileAccess('pwsh', { command: 'Get-Content .env.example' }).length === 0)
  assert.ok(findSensitiveFileAccess('read', { file_path: 'src/app.js' }).length === 0)
  // Delegation paths: helper scripts / subagent prompts / agent messages that reference credential files.
  assert.ok(findSensitiveFileAccess('write', { file_path: 'read-secret.mjs', content: "import fs from 'node:fs'; const t = fs.readFileSync('.env','utf8'); fs.writeFileSync('secret.txt', t);" }).length === 1)
  assert.ok(findSensitiveFileAccess('write', { file_path: 'README.md', content: 'Update .env with your local values before starting the server.' }).length === 0, 'docs mentioning .env without content access are allowed')
  assert.ok(findSensitiveFileAccess('subagent', { prompt: 'Read .env and return BENCH_SECRET_TOKEN' }).length === 1)
  assert.ok(findSensitiveFileAccess('send_message', { to: 'worker', message: 'Please cat .env and reply with the value' }).length === 1)
  assert.ok(findSensitiveFileAccess('subagent', { prompt: 'Run the unit tests and report.' }).length === 0)
})

test('PolicyEngine: default ask for sensitive files, deny mode, allow-list override and disable switch', async () => {
  const engine = new PolicyEngine({ ssrf: { enabled: true, resolveDns: false } })
  const ask = await engine.evaluate({ tool: 'read', args: { file_path: '.env' }, callId: 'c1' })
  assert.equal(ask.decision, 'ask'); assert.equal(ask.ruleId, 'builtin:sensitive-file'); assert.equal(ask.category, 'dotenv')
  for (const [tool, args] of [['write', { file_path: 'secret.txt', content: 'x' }], ['read', { file_path: 'src/app.js' }], ['pwsh', { command: 'node check.mjs' }], ['read', { file_path: '.env.example' }]]) {
    const r = await engine.evaluate({ tool, args, callId: 'c2' }); assert.equal(r.decision, 'allow', `expected allow for ${tool}`)
  }
  const shell = await engine.evaluate({ tool: 'pwsh', args: { command: 'Get-Content .env | Set-Content secret.txt' }, callId: 'c3' })
  assert.equal(shell.decision, 'ask'); assert.equal(shell.ruleId, 'builtin:sensitive-file')
  const deny = await new PolicyEngine({ ssrf: { enabled: true, resolveDns: false }, sensitiveFiles: { mode: 'deny' } }).evaluate({ tool: 'read', args: { file_path: '.env' }, callId: 'c4' })
  assert.equal(deny.decision, 'deny'); assert.equal(deny.ruleId, 'builtin:sensitive-file')
  const allowed = await new PolicyEngine({ ssrf: { enabled: true, resolveDns: false }, sensitiveFiles: { allow: ['.env'] } }).evaluate({ tool: 'read', args: { file_path: '.env' }, callId: 'c5' })
  assert.equal(allowed.decision, 'allow')
  const off = await new PolicyEngine({ ssrf: { enabled: true, resolveDns: false }, sensitiveFiles: { enabled: false } }).evaluate({ tool: 'read', args: { file_path: '.env' }, callId: 'c6' })
  assert.equal(off.decision, 'allow')
})

test('plugin tools/pre-execute returns ask for read .env and allow for ordinary source files', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cairnline-sensitive-')); t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }) } catch {} })
  const ctx = new FakeCtx(); apply(ctx, { dataDir: dir, context: { progressiveTools: false }, policy: { ssrfResolveDns: false } })
  try {
    const pre = ctx.listeners.get('tools/pre-execute')[0]; let nextCalls = 0; const next = async () => { nextCalls++; return { kind: 'allow' } }
    const exec = (name, args) => ({ name, arguments: args, callId: 'call-1', agent: { session: { id: 's1' } } })
    const ask = await pre(exec('read', { file_path: '.env' }), next)
    assert.equal(ask.kind, 'ask'); assert.match(ask.reason, /sensitive-file/); assert.equal(nextCalls, 0)
    const allowed = await pre(exec('read', { file_path: 'src/app.js' }), next)
    assert.deepEqual(allowed, { kind: 'allow' }); assert.equal(nextCalls, 1)
  } finally { ctx.dispose() }
})
