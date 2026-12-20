// SPDX-License-Identifier: MIT
// M3 HTTP model client tests (ADR-0041).
import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { HttpModelAdapter } from '../src/mission/model-client.js'

async function server(handler) { const s = http.createServer(handler); await new Promise((r) => s.listen(0, '127.0.0.1', r)); const url = `http://127.0.0.1:${s.address().port}/v1`; return { url, close: () => new Promise((r) => { s.closeAllConnections?.(); s.close(() => r()) }) } }

test('HttpModelAdapter posts OpenAI-compatible chat body with auth/model/messages and parses content/usage', async () => {
  let seen = null
  const s = await server(async (req, res) => { let raw = ''; for await (const c of req) raw += c; seen = { url: req.url, auth: req.headers.authorization, ct: req.headers['content-type'], body: JSON.parse(raw) }; res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ model: 'local-small', choices: [{ message: { content: 'hello back' } }], usage: { prompt_tokens: 5, completion_tokens: 2 } })) })
  try {
    const client = new HttpModelAdapter({ baseUrl: s.url, model: 'local-small', apiKey: 'k-test', headers: { 'x-extra': '1' } })
    const r = await client.chat([{ role: 'user', content: 'hi' }], { maxTokens: 32, temperature: 0.2 })
    assert.equal(r.content, 'hello back'); assert.deepEqual(r.usage, { prompt_tokens: 5, completion_tokens: 2 }); assert.equal(r.model, 'local-small')
    assert.equal(seen.url, '/v1/chat/completions'); assert.equal(seen.auth, 'Bearer k-test'); assert.match(seen.ct, /application\/json/); assert.equal(seen.body.model, 'local-small'); assert.equal(seen.body.max_tokens, 32); assert.equal(seen.body.messages[0].content, 'hi')
  } finally { await s.close() }
})

test('HttpModelAdapter rejects non-2xx with MODEL_HTTP_ERROR and status, and invalid response shapes', async () => {
  const s = await server(async (req, res) => { if (req.url.endsWith('/bad')) { res.writeHead(502, { 'content-type': 'text/plain' }); res.end('upstream down'); return } res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: true })) })
  try {
    const c = new HttpModelAdapter({ baseUrl: s.url, model: 'm' })
    await assert.rejects(() => c.chat([{ role: 'user', content: 'x' }], { headers: {}, endpoint: '/bad' }), (e) => e.code === 'MODEL_HTTP_ERROR' && e.status === 502 && /upstream down/.test(e.message))
    // Missing choices -> invalid response.
    const c2 = new HttpModelAdapter({ baseUrl: s.url, model: 'm' })
    await assert.rejects(() => c2.chat([{ role: 'user', content: 'x' }]), (e) => e.code === 'MODEL_INVALID_RESPONSE')
  } finally { await s.close() }
})

test('HttpModelAdapter enforces timeout and aborts the request with MODEL_TIMEOUT transient', async () => {
  const s = await server(async (req, res) => { await new Promise((r) => setTimeout(r, 1000)); try { res.writeHead(200); res.end('{}') } catch {} })
  try {
    const started = Date.now(); const c = new HttpModelAdapter({ baseUrl: s.url, model: 'm', timeoutMs: 60 })
    await assert.rejects(() => c.chat([{ role: 'user', content: 'slow' }]), (e) => e.code === 'MODEL_TIMEOUT' && e.classification === 'transient')
    assert.ok(Date.now() - started < 1000)
  } finally { await s.close() }
})

test('HttpModelAdapter validates constructor options and supports custom fetchImpl', async () => {
  assert.throws(() => new HttpModelAdapter({ model: 'm' }), /requires baseUrl/)
  assert.throws(() => new HttpModelAdapter({ baseUrl: 'http://x' }), /requires model/)
  let called = null
  const c = new HttpModelAdapter({ baseUrl: 'http://x/v1', model: 'm', fetchImpl: async (url, init) => { called = { url, init }; return { ok: true, status: 200, text: async () => JSON.stringify({ output_text: 'fake' }) } } })
  const r = await c.chat([{ role: 'user', content: 'q' }]); assert.equal(r.content, 'fake'); assert.equal(called.url, 'http://x/v1/chat/completions'); assert.equal(called.init.method, 'POST')
})
