// SPDX-License-Identifier: MIT
// M3 HTTP model client fixtures (ADR-0041).
import http from 'node:http'
import { HttpModelAdapter } from '../../src/mission/model-client.js'
async function server(handler) { const s = http.createServer(handler); await new Promise((r) => s.listen(0, '127.0.0.1', r)); return { url: `http://127.0.0.1:${s.address().port}/v1`, close: () => new Promise((r) => { s.closeAllConnections?.(); s.close(() => r()) }) } }

export default {
  name: 'm3-model-client', version: '0.1.0',
  fixtures: [
    {
      id: 'model-client-chat-success',
      title: 'OpenAI-compatible chat POST sends model/messages/auth and parses content/usage',
      async run() {
        let seen = null; const s = await server(async (req, res) => { let raw = ''; for await (const c of req) raw += c; seen = { url: req.url, auth: req.headers.authorization, body: JSON.parse(raw) }; res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ model: 'local-small', choices: [{ message: { content: 'hello back' } }], usage: { prompt_tokens: 5, completion_tokens: 2 } })) })
        try { const r = await new HttpModelAdapter({ baseUrl: s.url, model: 'local-small', apiKey: 'k-test' }).chat([{ role: 'user', content: 'hi' }], { maxTokens: 32 });
          const pass = r.content === 'hello back' && r.usage?.prompt_tokens === 5 && r.model === 'local-small' && seen.url === '/v1/chat/completions' && seen.auth === 'Bearer k-test' && seen.body.model === 'local-small' && seen.body.max_tokens === 32 && seen.body.messages[0].content === 'hi'
          return { pass, baseline: 'only route selection exists; no model API invocation', cairnline: `content="${r.content}"; usage=${JSON.stringify(r.usage)}; url=${seen.url}; authHeaderSet=${seen.auth === 'Bearer k-test'}` } } finally { await s.close() }
      },
    },
    {
      id: 'model-client-http-errors',
      title: 'Non-2xx -> MODEL_HTTP_ERROR with status; invalid response -> MODEL_INVALID_RESPONSE',
      async run() {
        const s = await server(async (req, res) => { if (req.url.endsWith('/bad')) { res.writeHead(502); res.end('upstream down'); return } res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: true })) })
        try { const c = new HttpModelAdapter({ baseUrl: s.url, model: 'm' }); let httpErr = null; let shapeErr = null
          try { await c.chat([{ role: 'user', content: 'x' }], { endpoint: '/bad' }) } catch (e) { httpErr = e }
          try { await c.chat([{ role: 'user', content: 'x' }]) } catch (e) { shapeErr = e }
          const pass = httpErr?.code === 'MODEL_HTTP_ERROR' && httpErr.status === 502 && /upstream down/.test(httpErr.message) && shapeErr?.code === 'MODEL_INVALID_RESPONSE'
          return { pass, baseline: 'HTTP errors or malformed model payloads surface as opaque failures', cairnline: `http=${httpErr?.code}/${httpErr?.status}; shape=${shapeErr?.code}` } } finally { await s.close() }
      },
    },
    {
      id: 'model-client-timeout',
      title: 'Slow model server is aborted with transient MODEL_TIMEOUT',
      async run() {
        const s = await server(async (req, res) => { await new Promise((r) => setTimeout(r, 1000)); try { res.writeHead(200); res.end('{}') } catch {} })
        try { const started = Date.now(); let err = null; try { await new HttpModelAdapter({ baseUrl: s.url, model: 'm', timeoutMs: 60 }).chat([{ role: 'user', content: 'slow' }]) } catch (e) { err = e }
          const elapsed = Date.now() - started; const pass = err?.code === 'MODEL_TIMEOUT' && err.classification === 'transient' && elapsed < 1000
          return { pass, baseline: 'hung model request blocks worker indefinitely', cairnline: `code=${err?.code}; elapsedMs=${elapsed}; classification=${err?.classification}` } } finally { await s.close() }
      },
    },
    {
      id: 'model-client-validation-injectable',
      title: 'Constructor validates baseUrl/model and supports injected fetchImpl/output_text',
      async run() {
        let a = false; let b = false; try { new HttpModelAdapter({ model: 'm' }) } catch { a = true } try { new HttpModelAdapter({ baseUrl: 'http://x' }) } catch { b = true }
        let called = null; const c = new HttpModelAdapter({ baseUrl: 'http://x/v1', model: 'm', fetchImpl: async (url, init) => { called = { url, init }; return { ok: true, status: 200, text: async () => JSON.stringify({ output_text: 'fake' }) } } }); const r = await c.chat([{ role: 'user', content: 'q' }])
        const pass = a && b && r.content === 'fake' && called.url === 'http://x/v1/chat/completions' && called.init.method === 'POST'
        return { pass, baseline: 'missing option validation or non-injectable fetch', cairnline: `invalidRejected=${a && b}; content="${r.content}"; url=${called.url}` }
      },
    },
  ],
}
