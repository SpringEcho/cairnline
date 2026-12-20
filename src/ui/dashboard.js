// SPDX-License-Identifier: MIT
// M2 basic read-only mission dashboard (ADR-0030): server-rendered HTML + JSON
// state from MissionRuntime and BudgetLedger. Local-only by default (127.0.0.1),
// no write endpoints, no external assets or credentials.

import http from 'node:http'
import crypto from 'node:crypto'

const escapeHtml = (value) => String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;')

export function buildDashboardState({ runtime, ledger = null, coordinator = null, mergeQueue = null, now = Date.now() } = {}) {
  if (!runtime) throw new TypeError('buildDashboardState requires runtime')
  const missions = runtime.listMissions().map((summary) => {
    const state = runtime.getState(summary.id) ?? { mission: summary, tasks: [], attempts: [], evaluations: [] }
    const mission = state.mission ?? summary
    return {
      id: mission.id, goal: mission.goal ?? '', status: mission.status ?? summary.status, revision: mission.revision ?? 0,
      planVersion: mission.planVersion ?? 0, blockedReason: mission.blockedReason ?? null,
      tasks: (state.tasks ?? []).map((task) => ({ id: task.id, goal: task.goal ?? '', status: task.status ?? 'unknown', attemptCount: task.attemptCount ?? 0 })),
      attempts: (state.attempts ?? []).map((attempt) => ({ id: attempt.id, taskId: attempt.taskId ?? null, epoch: attempt.epoch ?? null, status: attempt.status ?? 'unknown', workerId: attempt.workerId ?? null, sessionId: attempt.sessionId ?? null, error: attempt.error ?? null })),
      evaluations: (state.evaluations ?? []).map((evaluation) => ({ taskId: evaluation.taskId ?? null, attemptId: evaluation.attemptId ?? null, verdict: evaluation.verdict ?? 'unknown', evaluatorId: evaluation.evaluatorId ?? null, reason: evaluation.reason ?? '' })),
    }
  })
  const accounts = ledger && ledger.accounts instanceof Map
    ? [...ledger.accounts.values()].map((account) => ({ id: account.id, kind: account.kind ?? null, parentId: account.parentId ?? null, limits: account.limits ?? {}, settled: account.settled ?? {}, reserved: account.reserved ?? {} }))
    : []
  const roleBindings = []
  if (coordinator && coordinator.missions instanceof Map) {
    for (const [missionId, record] of coordinator.missions) {
      if (!record?.sessions) continue
      for (const [sessionId, info] of record.sessions) roleBindings.push({ missionId, sessionId, role: info?.role ?? 'unknown' })
    }
  }
  const counts = { missions: missions.length, running: 0, blocked: 0, completed: 0, failed: 0 }
  for (const m of missions) if (Object.prototype.hasOwnProperty.call(counts, m.status)) counts[m.status]++
  const escalations = typeof mergeQueue?.escalationsList === 'function' ? mergeQueue.escalationsList() : []
  const conflictMissions = typeof mergeQueue?.status === 'function' ? (mergeQueue.status().conflictMissions ?? {}) : {}
  return { generatedAt: now, counts, missions, accounts, roleBindings, escalations, conflictMissions }
}

const table = (headers, rows, emptyText) => {
  if (!rows.length) return `<p class="empty">${escapeHtml(emptyText)}</p>`
  return `<table><thead><tr>${headers.map((h) => `<th>${escapeHtml(h)}</th>`).join('')}</tr></thead><tbody>${rows.map((cells) => `<tr>${cells.map((cell) => `<td>${cell}</td>`).join('')}</tr>`).join('')}</tbody></table>`
}
const usage = (bucket) => `${escapeHtml(bucket.settled?.tokensIn ?? 0)}+${escapeHtml(bucket.reserved?.tokensIn ?? 0)} / ${escapeHtml(bucket.limits?.tokensIn ?? '∞')} in; ${escapeHtml(bucket.settled?.tokensOut ?? 0)}+${escapeHtml(bucket.reserved?.tokensOut ?? 0)} / ${escapeHtml(bucket.limits?.tokensOut ?? '∞')} out`

export function renderDashboardHtml(state, options = {}) {
  const token = options.token ?? ''
  const missionRows = state.missions.map((m) => [
    `<strong>${escapeHtml(m.id)}</strong>`, escapeHtml(m.status) + (m.blockedReason ? ` <span class="warn">(${escapeHtml(m.blockedReason)})</span>` : ''), escapeHtml(m.goal),
    escapeHtml(m.tasks.map((t) => `${t.id}:${t.status}@${t.attemptCount}`).join(', ') || '—'),
    escapeHtml(m.attempts.map((a) => `${a.taskId ?? '?'}:e${a.epoch ?? '?'}:${a.status}`).join(', ') || '—'),
    escapeHtml(m.evaluations.map((e) => `${e.taskId ?? '?'}:${e.verdict}`).join(', ') || '—'),
  ])
  const attemptRows = state.missions.flatMap((m) => m.attempts.map((a) => [escapeHtml(m.id), escapeHtml(a.id), escapeHtml(a.taskId ?? '—'), escapeHtml(a.epoch ?? '—'), escapeHtml(a.status), escapeHtml(a.workerId ?? '—'), escapeHtml(a.sessionId ?? '—')]))
  const evaluationRows = state.missions.flatMap((m) => m.evaluations.map((e) => [escapeHtml(m.id), escapeHtml(e.taskId ?? '—'), escapeHtml(e.attemptId ?? '—'), escapeHtml(e.verdict), escapeHtml(e.evaluatorId ?? '—'), escapeHtml(e.reason ?? '')]))
  const accountRows = state.accounts.map((a) => [`<code>${escapeHtml(a.id)}</code>`, escapeHtml(a.kind ?? '—'), escapeHtml(a.parentId ?? '—'), usage(a)])
  const roleRows = state.roleBindings.map((b) => [escapeHtml(b.missionId), escapeHtml(b.sessionId), escapeHtml(b.role)])
  const escalationRows = (state.escalations ?? []).map((e) => [
    `<code>${escapeHtml(e.id)}</code>`, escapeHtml(e.itemId), escapeHtml((e.conflicts ?? []).join(', ')), escapeHtml(e.status),
    e.status === 'open'
      ? `<form method="POST" action="/api/escalations/${encodeURIComponent(e.itemId)}/resolve"><input type="hidden" name="token" value="${escapeHtml(token)}"><input name="resolvedBy" value="human" aria-label="resolved by"><input name="note" placeholder="resolution note" aria-label="note"><button type="submit">Resolve</button></form>`
      : `${escapeHtml(e.resolvedBy ?? '')}${e.note ? `: ${escapeHtml(e.note)}` : ''}`,
  ])
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="refresh" content="5"><title>Cairnline Mission Dashboard</title>
<style>body{font-family:system-ui,Segoe UI,Arial,sans-serif;margin:24px;background:#0f1419;color:#e6edf3}h1,h2{font-weight:600} .meta{color:#8b949e;font-size:13px}.cards{display:flex;gap:12px;flex-wrap:wrap;margin:16px 0}.card{background:#161b22;border:1px solid #30363d;border-radius:8px;padding:12px 16px;min-width:110px}.card b{display:block;font-size:22px}table{border-collapse:collapse;width:100%;margin:8px 0 20px;font-size:13px}th,td{border:1px solid #30363d;padding:6px 8px;text-align:left;vertical-align:top}th{background:#161b22}.warn{color:#f0883e}.empty{color:#8b949e}code{font-size:12px}</style></head><body>
<h1>Cairnline Mission Dashboard</h1><p class="meta">Read-only · generated ${escapeHtml(new Date(state.generatedAt).toISOString())} · auto-refresh 5s · <a href="/api/state" style="color:#58a6ff">/api/state JSON</a></p>
<div class="cards"><div class="card"><span>Missions</span><b>${escapeHtml(state.counts.missions)}</b></div><div class="card"><span>Running</span><b>${escapeHtml(state.counts.running)}</b></div><div class="card"><span>Blocked</span><b>${escapeHtml(state.counts.blocked)}</b></div><div class="card"><span>Completed</span><b>${escapeHtml(state.counts.completed)}</b></div><div class="card"><span>Failed</span><b>${escapeHtml(state.counts.failed)}</b></div><div class="card"><span>Accounts</span><b>${escapeHtml(state.accounts.length)}</b></div></div>
<h2>Missions</h2>${table(['Mission', 'Status', 'Goal', 'Tasks', 'Attempts', 'Evaluations'], missionRows, 'No missions yet.')}
<h2>Attempts</h2>${table(['Mission', 'Attempt', 'Task', 'Epoch', 'Status', 'Worker', 'Session'], attemptRows, 'No attempts recorded.')}
<h2>Evaluations &amp; evidence verdicts</h2>${table(['Mission', 'Task', 'Attempt', 'Verdict', 'Evaluator', 'Reason'], evaluationRows, 'No evaluations recorded.')}
<h2>HITL conflict escalations</h2>${table(['Escalation', 'Item', 'Conflicts', 'Status', 'Resolution / action'], escalationRows, 'No conflict escalations.')}
<h2>Budget accounts</h2>${table(['Account', 'Kind', 'Parent', 'Usage (tokens in / out)'], accountRows, 'No budget ledger attached or no accounts yet.')}
<h2>Role bindings</h2>${table(['Mission', 'Session', 'Role'], roleRows, 'No session role bindings recorded.')}
<p class="meta">Cairnline basic dashboard (ADR-0030) · read-only local view · no external scripts</p></body></html>`
}

/**
 * Start a local read-only dashboard server. Returns after listening.
 * @param {{runtime:any, ledger?:any, coordinator?:any, host?:string, port?:number, now?:()=>number}} options
 */
export function createDashboardServer(options = {}) {
  if (!options.runtime) throw new TypeError('createDashboardServer requires runtime')
  const host = options.host ?? '127.0.0.1'
  const port = Number.isFinite(options.port) ? options.port : 0
  const now = typeof options.now === 'function' ? options.now : Date.now
  const token = typeof options.token === 'string' && options.token ? options.token : crypto.randomBytes(24).toString('hex')
  const server = http.createServer(async (req, res) => {
    try {
      const pathname = new URL(req.url ?? '/', 'http://localhost').pathname
      const resolveMatch = pathname.match(/^\/api\/escalations\/([^/]+)\/resolve$/)
      if (req.method === 'POST' && resolveMatch) {
        if (options.checkOrigin !== false) {
          const origin = req.headers.origin
          if (origin) { let originHost = null; try { originHost = new URL(origin).host } catch { /* invalid origin */ } if (originHost !== req.headers.host) { res.writeHead(403, { 'content-type': 'application/json; charset=utf-8' }); res.end(JSON.stringify({ error: 'origin rejected' })); return } }
          const site = req.headers['sec-fetch-site']
          if (site && site !== 'same-origin' && site !== 'none') { res.writeHead(403, { 'content-type': 'application/json; charset=utf-8' }); res.end(JSON.stringify({ error: 'cross-site request rejected' })); return }
        }
        if (typeof options.mergeQueue?.resolveEscalation !== 'function') { res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' }); res.end(JSON.stringify({ error: 'merge queue not attached' })); return }
        let raw = ''; for await (const chunk of req) { raw += chunk; if (raw.length > 65536) { res.writeHead(413, { 'content-type': 'application/json; charset=utf-8' }); res.end(JSON.stringify({ error: 'payload too large' })); return } }
        let body = {}
        try { body = raw ? (raw.trim().startsWith('{') ? JSON.parse(raw) : Object.fromEntries(new URLSearchParams(raw))) : {} } catch { body = {} }
        if (options.allowUnauthenticatedWrites !== true && String(body.token ?? req.headers['x-cairnline-token'] ?? '') !== token) { res.writeHead(403, { 'content-type': 'application/json; charset=utf-8' }); res.end(JSON.stringify({ error: 'missing or invalid CSRF token' })); return }
        const itemId = decodeURIComponent(resolveMatch[1])
        let resolved = null
        try { resolved = options.mergeQueue.resolveEscalation(itemId, { resolvedBy: String(body.resolvedBy ?? 'human'), note: String(body.note ?? '') }) } catch (error) {
          if (error?.code === 'QUEUE_LOCKED') { res.writeHead(409, { 'content-type': 'application/json; charset=utf-8' }); res.end(JSON.stringify({ error: 'merge queue busy; retry later' })); return }
          throw error
        }
        if (!resolved) { res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' }); res.end(JSON.stringify({ error: 'no open escalation for item' })); return }
        res.writeHead(303, { location: '/', 'cache-control': 'no-store' }); res.end(); return
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { 'content-type': 'application/json; charset=utf-8', allow: 'GET, HEAD' })
        res.end(JSON.stringify({ error: 'method not allowed; dashboard is read-only' }))
        return
      }
      if (pathname === '/api/state') {
        const body = JSON.stringify(buildDashboardState({ runtime: options.runtime, ledger: options.ledger ?? null, coordinator: options.coordinator ?? null, mergeQueue: options.mergeQueue ?? null, now: now() }))
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(req.method === 'HEAD' ? undefined : body)
        return
      }
      if (pathname === '/' || pathname === '/index.html') {
        const body = renderDashboardHtml(buildDashboardState({ runtime: options.runtime, ledger: options.ledger ?? null, coordinator: options.coordinator ?? null, mergeQueue: options.mergeQueue ?? null, now: now() }), { token })
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
        res.end(req.method === 'HEAD' ? undefined : body)
        return
      }
      res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ error: 'not found' }))
    } catch (error) {
      res.writeHead(500, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ error: error?.message ?? 'dashboard error' }))
    }
  })
  return new Promise((resolve, reject) => {
    const onError = (error) => reject(error)
    server.once('error', onError)
    server.listen(port, host, () => {
      server.off('error', onError)
      const address = server.address()
      resolve({ server, host, port: address.port, url: `http://${host}:${address.port}`, token, close: () => new Promise((done) => server.close(() => done())) })
    })
  })
}
