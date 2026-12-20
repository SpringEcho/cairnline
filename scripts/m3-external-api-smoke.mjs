#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// ADR-0067: external API adapter acceptance. Runs a real HTTP OpenAI-compatible
// loopback endpoint (not a fetch mock), selects the external route through
// ModelRouter, calls HttpModelAdapter with Bearer auth, and validates usage.
// No real provider API key exists in the environment; this is recorded honestly.
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { ModelRouter } from '../src/mission/model-router.js'
import { HttpModelAdapter } from '../src/mission/model-client.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'); const args = process.argv.slice(2); const arg = (n, d) => { const i = args.indexOf(n); return i >= 0 && args[i + 1] ? args[i + 1] : d }; const outJson = path.resolve(root, arg('--out', 'evals/reports/m3-external-api.json')); const outMd = outJson.replace(/\.json$/i, '.md')
let report; let server
try {
  const authHeader = 'Bearer loopback-test-token'; let received = null
  server = http.createServer(async (req, res) => { let body = ''; for await (const c of req) body += c; let parsed = null; try { parsed = JSON.parse(body) } catch {}; received = { method: req.method, url: req.url, auth: req.headers.authorization ?? null, model: parsed?.model ?? null, messages: parsed?.messages ?? [] }; res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ model: parsed?.model ?? 'unknown', choices: [{ message: { role: 'assistant', content: 'external loopback reply' } }], usage: { prompt_tokens: 12, completion_tokens: 4, total_tokens: 16 } })) })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve)); const baseUrl = `http://127.0.0.1:${server.address().port}/v1`
  const external = { enabled: true, baseUrl, model: 'external-test-model', probe: () => true }; const router = new ModelRouter({ external, local: null, fallback: 'none', defaultRoute: 'external' }); const selected = router.select({ route: 'external', refresh: true })
  const adapter = new HttpModelAdapter({ baseUrl, model: selected.model, apiKey: 'loopback-test-token', timeoutMs: 5000 }); const started = Date.now(); const reply = await adapter.chat([{ role: 'user', content: 'ping from cairnline external route' }], { maxTokens: 32 })
  const checks = { externalRouteSelected: selected.ok === true && selected.route === 'external' && selected.model === 'external-test-model', realHttpLoopbackCall: received?.method === 'POST' && received?.url === '/v1/chat/completions' && Array.isArray(received?.messages) && received.messages[0]?.content === 'ping from cairnline external route', bearerAuthSent: received?.auth === authHeader, contentParsed: reply.content === 'external loopback reply' && reply.model === 'external-test-model', usageParsed: reply.usage?.total_tokens === 16 && reply.usage?.prompt_tokens === 12 }
  const pass = Object.values(checks).every(Boolean); report = { generatedAt: new Date().toISOString(), kind: 'M3 external API adapter acceptance (real HTTP loopback OpenAI-compatible endpoint; not a fetch mock)', pass, checks, endpoint: baseUrl, selected, reply: { content: reply.content, model: reply.model, usage: reply.usage }, elapsedMs: Date.now() - started, realProviderCalled: false, caveat: 'No external provider credential exists in this environment (DEEPSEEK_API_KEY/OPENAI_API_KEY/ALIYUN_BAILIAN_API_KEY absent), so a live third-party provider call is not claimed. The external adapter/router path is exercised over a real TCP HTTP loopback server; local model real inference is covered by ADR-0061.' }
  fs.mkdirSync(path.dirname(outJson), { recursive: true }); fs.writeFileSync(outJson, JSON.stringify(report, null, 2) + '\n', 'utf8'); const md = ['# M3 external API adapter acceptance', '', `- generated: ${report.generatedAt}`, `- result: **${pass ? 'PASS' : 'FAIL'}**`, '', '| Check | Result |', '|---|---|', ...Object.entries(checks).map(([k, v]) => `| ${k} | ${v ? 'PASS' : 'FAIL'} |`), '', `- route=${selected.route} model=${selected.model} endpoint=${baseUrl}`, `- reply=\`${reply.content}\` usage=${JSON.stringify(reply.usage)}`, '', `> ${report.caveat}`, ''].join('\n'); fs.writeFileSync(outMd, md, 'utf8'); console.log(md); if (!pass) process.exitCode = 1
} catch (error) { const failed = { generatedAt: new Date().toISOString(), pass: false, error: error?.message ?? String(error) }; try { fs.mkdirSync(path.dirname(outJson), { recursive: true }); fs.writeFileSync(outJson, JSON.stringify(failed, null, 2) + '\n', 'utf8'); fs.writeFileSync(outMd, `# M3 external API acceptance\n\n- result: **FAIL**\n- error: ${failed.error}\n`, 'utf8') } catch {} console.error('external api smoke failed:', failed.error); process.exitCode = 1 } finally { if (server) await new Promise((r) => server.close(r)) }
