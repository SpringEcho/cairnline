// SPDX-License-Identifier: MIT
// ADR-0054: external CLI workers must not inherit host secrets by default.
import test from 'node:test'
import assert from 'node:assert/strict'
import { CliWorkerAdapter } from '../src/mission/cli-adapter.js'
test('CliWorkerAdapter strips host API keys/tokens by default and passes only allowlisted env + explicit env + input', async () => {
  process.env.DEEPSEEK_API_KEY = 'sk-host-secret-should-not-leak'; process.env.MY_CUSTOM_TOKEN = 'token-should-not-leak'
  try {
    const script = "const e=process.env; process.stdout.write(JSON.stringify({hasKey:!!e.DEEPSEEK_API_KEY,hasToken:!!e.MY_CUSTOM_TOKEN,hasPath:!!(e.PATH||e.Path),explicit:e.APP_MODE,worker:e.CAIRNLINE_WORKER_ID,input:JSON.parse(e.CAIRNLINE_INPUT).task.id}))"
    const out = await new CliWorkerAdapter({ id: 'safe-cli', command: process.execPath, args: ['-e', script], env: { APP_MODE: 'test' } }).run({ task: { id: 't1' } })
    assert.equal(out.output.hasKey, false); assert.equal(out.output.hasToken, false); assert.ok(out.output.hasPath); assert.equal(out.output.explicit, 'test'); assert.equal(out.output.worker, 'safe-cli'); assert.equal(out.output.input, 't1')
    // inheritEnv is explicit, but still strips secret-looking host keys unless explicitly supplied via env.
    const inherited = await new CliWorkerAdapter({ command: process.execPath, args: ['-e', script], inheritEnv: true }).run({ task: { id: 't2' } })
    assert.equal(inherited.output.hasKey, false); assert.equal(inherited.output.hasToken, false)
    const explicitSecret = await new CliWorkerAdapter({ command: process.execPath, args: ['-e', 'process.stdout.write(process.env.APP_TOKEN||"none")'], env: { APP_TOKEN: 'caller-owned' } }).run({})
    assert.equal(explicitSecret.output, 'caller-owned')
  } finally { delete process.env.DEEPSEEK_API_KEY; delete process.env.MY_CUSTOM_TOKEN }
})
