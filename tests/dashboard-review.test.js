// SPDX-License-Identifier: MIT
// ADR-0085: dashboard human review entry for pending proposals and
// pending_review memory records (token + Origin / Sec-Fetch-Site guarded).
import test from 'node:test'
import assert from 'node:assert/strict'
import { MissionRuntime } from '../src/mission/runtime.js'
import { ProposalPipeline } from '../src/learning/proposals.js'
import { MemoryService } from '../src/memory/memory-service.js'
import { buildDashboardState, renderDashboardHtml, createDashboardServer } from '../src/ui/dashboard.js'

const form = (fields) => new URLSearchParams(Object.entries(fields).filter(([, v]) => v !== undefined)).toString()
const post = (url, fields, headers = {}) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers }, body: form(fields), redirect: 'manual' })

test('dashboard state/HTML lists only pending proposals and pending_review memory, escapes content, and labels the human review entry', async () => {
  const rt = new MissionRuntime({ clock: () => 1000 })
  const proposals = new ProposalPipeline({ clock: () => 1000 })
  const pending = proposals.recordFailure({ reason: 'tool <script>alert(1)</script> misuse', evidence: [{ ref: 'ev:1' }], targetVersion: 'worker@1' }).proposal
  const accepted = proposals.recordFailure({ reason: 'context loss after compaction' }).proposal
  proposals.review(accepted.id, { decision: 'accept', reviewer: 'alice' })
  const rejected = proposals.recordFailure({ reason: 'plan dependency cycle' }).proposal
  proposals.review(rejected.id, { decision: 'reject', reviewer: 'bob' })
  const memory = new MemoryService({ clock: () => 1000 })
  const pendingMem = (await memory.remember({ scope: 'global', content: 'prefer <b>tabs</b> over spaces in Makefiles' })).record
  const approvedMem = (await memory.remember({ scope: 'global', approved: true, content: 'approved global memory is not pending' })).record
  assert.equal(pending.status, 'pending_review'); assert.equal(accepted.status, 'accepted'); assert.equal(rejected.status, 'rejected')
  assert.equal(pendingMem.status, 'pending_review'); assert.equal(approvedMem.status, 'approved')

  const state = buildDashboardState({ runtime: rt, proposals, memory, now: 2000 })
  assert.deepEqual(state.pendingProposals.map((p) => p.id), [pending.id])
  assert.deepEqual(state.pendingMemory.map((m) => m.id), [pendingMem.id])
  assert.equal(state.pendingProposals[0].targetVersion, 'worker@1'); assert.deepEqual(state.pendingProposals[0].evidence, [{ ref: 'ev:1' }])

  const html = renderDashboardHtml(state, { token: 'tok<&>' })
  assert.ok(html.includes('Human review · Proposals')); assert.ok(html.includes('Human review · Memory'))
  assert.ok(html.includes('人类审核入口')); assert.ok(html.includes('never auto-apply')); assert.ok(html.includes('applied stays false')); assert.ok(html.includes('applied=false'))
  assert.ok(html.includes(`action="/api/proposals/${pending.id}/review"`)); assert.ok(html.includes(`action="/api/memory/${pendingMem.id}/review"`))
  assert.ok(html.includes('name="decision" value="accept"')); assert.ok(html.includes('name="decision" value="reject"')); assert.ok(html.includes('name="decision" value="approve"'))
  assert.ok(html.includes('value="tok&lt;&amp;&gt;"'), 'CSRF token must be HTML-escaped in the hidden input')
  assert.ok(!html.includes('<script>alert(1)</script>')); assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'))
  assert.ok(!html.includes('<b>tabs</b>')); assert.ok(html.includes('&lt;b&gt;tabs&lt;/b&gt;'))
  assert.ok(!html.includes(accepted.id)); assert.ok(!html.includes(rejected.id)); assert.ok(!html.includes(approvedMem.id))
  assert.ok(!/<script[\s>]/i.test(html), 'no executable script tags')

  const empty = renderDashboardHtml(buildDashboardState({ runtime: rt, now: 2000 }), { token: 't' })
  assert.ok(empty.includes('No proposals pending review')); assert.ok(empty.includes('No memory records pending review'))
  assert.ok(!empty.includes('/api/proposals/')); assert.ok(!empty.includes('/api/memory/'))

  // Plain arrays are accepted as review sources too.
  const fromArrays = buildDashboardState({ runtime: rt, proposals: [proposals.get(pending.id)], memory: [pendingMem], now: 2000 })
  assert.deepEqual(fromArrays.pendingProposals.map((p) => p.id), [pending.id]); assert.deepEqual(fromArrays.pendingMemory.map((m) => m.id), [pendingMem.id])
})

test('proposal review POST enforces CSRF token + Origin / Sec-Fetch-Site and records accept/reject without applying', async (t) => {
  const rt = new MissionRuntime({ clock: () => 1000 })
  const proposals = new ProposalPipeline({ clock: () => 1000 })
  const a = proposals.recordFailure({ reason: 'tool misuse: exit code 127' }).proposal
  const b = proposals.recordFailure({ reason: 'tool misuse: bad flag' }).proposal
  const c = proposals.recordFailure({ reason: 'acceptance requirement missing' }).proposal
  const dashboard = await createDashboardServer({ runtime: rt, proposals, port: 0, token: 'secret-token' })
  t.after(() => dashboard.close())
  const url = (id) => `${dashboard.url}/api/proposals/${encodeURIComponent(id)}/review`

  let res = await post(url(a.id), { decision: 'accept' })
  assert.equal(res.status, 403); assert.equal(proposals.get(a.id).status, 'pending_review')
  res = await post(url(a.id), { decision: 'accept', token: 'wrong-token' })
  assert.equal(res.status, 403); assert.equal(proposals.get(a.id).status, 'pending_review')
  res = await post(url(a.id), { decision: 'accept', token: 'secret-token' }, { origin: 'http://evil.example' })
  assert.equal(res.status, 403); assert.equal(proposals.get(a.id).status, 'pending_review')
  res = await post(url(a.id), { decision: 'accept', token: 'secret-token' }, { 'sec-fetch-site': 'cross-site' })
  assert.equal(res.status, 403); assert.equal(proposals.get(a.id).status, 'pending_review')
  res = await post(url(a.id), { decision: 'accept', token: 'secret-token' }, { 'sec-fetch-site': 'same-site' })
  assert.equal(res.status, 403); assert.equal(proposals.get(a.id).status, 'pending_review')
  assert.equal((await fetch(url(a.id))).status, 405)
  res = await post(url(a.id), { decision: 'maybe', token: 'secret-token' })
  assert.equal(res.status, 400); assert.equal(proposals.get(a.id).status, 'pending_review')

  // Correct token + same-origin fetch metadata: accept.
  res = await post(url(a.id), { decision: 'accept', reviewer: 'alice', note: 'add regression case', token: 'secret-token' }, { origin: dashboard.url, 'sec-fetch-site': 'same-origin' })
  assert.equal(res.status, 303); assert.equal(res.headers.get('location'), '/')
  const pa = proposals.get(a.id)
  assert.equal(pa.status, 'accepted'); assert.equal(pa.reviewedBy, 'alice'); assert.equal(pa.reviewNote, 'add regression case'); assert.ok(Number.isFinite(pa.reviewedAt))
  assert.equal(pa.applied, false, 'dashboard review must never auto-apply'); assert.equal(pa.materialized, undefined, 'dashboard review must not materialize files')

  // Double review -> 409, state unchanged.
  res = await post(url(a.id), { decision: 'reject', token: 'secret-token' })
  assert.equal(res.status, 409); assert.equal(proposals.get(a.id).status, 'accepted')
  // Unknown proposal -> 404.
  res = await post(url('prop_missing'), { decision: 'accept', token: 'secret-token' })
  assert.equal(res.status, 404)
  // Reject via header token + JSON body.
  res = await fetch(url(b.id), { method: 'POST', headers: { 'content-type': 'application/json', 'x-cairnline-token': 'secret-token' }, body: JSON.stringify({ decision: 'reject', reviewer: 'bob', note: 'duplicate' }), redirect: 'manual' })
  assert.equal(res.status, 303)
  const pb = proposals.get(b.id)
  assert.equal(pb.status, 'rejected'); assert.equal(pb.reviewedBy, 'bob'); assert.equal(pb.reviewNote, 'duplicate'); assert.equal(pb.applied, false)
  // Accept c, then the page must no longer offer forms for any of the reviewed proposals.
  res = await post(url(c.id), { decision: 'accept', token: 'secret-token' })
  assert.equal(res.status, 303); assert.equal(proposals.get(c.id).status, 'accepted'); assert.equal(proposals.get(c.id).applied, false)
  const html = await (await fetch(`${dashboard.url}/`)).text()
  assert.ok(!html.includes(`/api/proposals/${a.id}/review`)); assert.ok(!html.includes(`/api/proposals/${b.id}/review`)); assert.ok(!html.includes(`/api/proposals/${c.id}/review`))
  assert.ok(html.includes('No proposals pending review'))
})

test('memory review POST approves/rejects pending_review records only, guarded by the same CSRF checks', async (t) => {
  const rt = new MissionRuntime({ clock: () => 1000 })
  const memory = new MemoryService({ clock: () => 1000 })
  const m1 = (await memory.remember({ scope: 'global', content: 'global candidate one for review' })).record
  const m2 = (await memory.remember({ scope: 'global', content: 'global candidate two for review' })).record
  const m3 = (await memory.remember({ scope: 'project', content: 'project memory approved immediately' })).record
  assert.equal(m1.status, 'pending_review'); assert.equal(m2.status, 'pending_review'); assert.equal(m3.status, 'approved')
  const dashboard = await createDashboardServer({ runtime: rt, memory, port: 0, token: 'mem-token' })
  t.after(() => dashboard.close())
  const url = (id) => `${dashboard.url}/api/memory/${encodeURIComponent(id)}/review`
  const statusOf = (id) => memory.export({ includePending: true }).find((r) => r.id === id)?.status

  let res = await post(url(m1.id), { decision: 'approve' })
  assert.equal(res.status, 403); assert.equal(statusOf(m1.id), 'pending_review')
  res = await post(url(m1.id), { decision: 'approve', token: 'wrong' })
  assert.equal(res.status, 403); assert.equal(statusOf(m1.id), 'pending_review')
  res = await post(url(m1.id), { decision: 'approve', token: 'mem-token' }, { origin: 'http://evil.example' })
  assert.equal(res.status, 403); assert.equal(statusOf(m1.id), 'pending_review')
  res = await post(url(m1.id), { decision: 'approve', token: 'mem-token' }, { 'sec-fetch-site': 'cross-site' })
  assert.equal(res.status, 403); assert.equal(statusOf(m1.id), 'pending_review')
  assert.equal((await fetch(url(m1.id))).status, 405)
  res = await post(url(m1.id), { decision: 'maybe', token: 'mem-token' })
  assert.equal(res.status, 400); assert.equal(statusOf(m1.id), 'pending_review')

  // Pending global records are not recallable before approval.
  const before = await memory.recall('global candidate one for review', { scope: 'global', maxItems: 10 })
  assert.ok(!before.some((r) => r.id === m1.id))
  res = await post(url(m1.id), { decision: 'approve', token: 'mem-token' }, { origin: dashboard.url, 'sec-fetch-site': 'same-origin' })
  assert.equal(res.status, 303); assert.equal(res.headers.get('location'), '/')
  assert.equal(statusOf(m1.id), 'approved')
  const after = await memory.recall('global candidate one for review', { scope: 'global', maxItems: 10 })
  assert.ok(after.some((r) => r.id === m1.id), 'approved global memory becomes recallable')
  // Double review -> 409.
  res = await post(url(m1.id), { decision: 'reject', token: 'mem-token' })
  assert.equal(res.status, 409); assert.equal(statusOf(m1.id), 'approved')

  // Reject m2 (also via the `approved=false` alias).
  res = await post(url(m2.id), { approved: 'false', token: 'mem-token' })
  assert.equal(res.status, 303); assert.equal(statusOf(m2.id), 'rejected')
  // Non-pending record -> 409; unknown -> 404.
  res = await post(url(m3.id), { decision: 'reject', token: 'mem-token' })
  assert.equal(res.status, 409); assert.equal(statusOf(m3.id), 'approved')
  assert.equal((await post(url('mem_missing'), { decision: 'approve', token: 'mem-token' })).status, 404)

  const html = await (await fetch(`${dashboard.url}/`)).text()
  assert.ok(!html.includes(`/api/memory/${m1.id}/review`)); assert.ok(!html.includes(`/api/memory/${m2.id}/review`))
  assert.ok(html.includes('No memory records pending review'))
})

test('dashboard without proposals/memory stays backward compatible: empty sections, 404 on review POSTs', async (t) => {
  const rt = new MissionRuntime({ clock: () => 1000 })
  const dashboard = await createDashboardServer({ runtime: rt, port: 0 })
  t.after(() => dashboard.close())
  const html = await (await fetch(`${dashboard.url}/`)).text()
  assert.ok(html.includes('No proposals pending review')); assert.ok(html.includes('No memory records pending review'))
  assert.ok(!html.includes('/api/proposals/')); assert.ok(!html.includes('/api/memory/'))
  const state = await (await fetch(`${dashboard.url}/api/state`)).json()
  assert.deepEqual(state.pendingProposals, []); assert.deepEqual(state.pendingMemory, [])
  const proposalsOff = await post(`${dashboard.url}/api/proposals/prop_x/review`, { decision: 'accept', token: dashboard.token })
  assert.equal(proposalsOff.status, 404)
  const memoryOff = await post(`${dashboard.url}/api/memory/mem_x/review`, { decision: 'approve', token: dashboard.token })
  assert.equal(memoryOff.status, 404)
})
