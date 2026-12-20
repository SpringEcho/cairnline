// SPDX-License-Identifier: MIT
// ADR-0031: plugin startup auto-recovers expired in-flight attempts.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MissionRuntime } from '../src/mission/runtime.js'
import { apply } from '../src/index.js'

class FakeCtx {
  constructor() { this.agents = []; this.listeners = new Map(); this.effects = []; this.tools = { registered: [], register: (tool) => { this.tools.registered.push(tool); return () => {} }, getAll: () => this.tools.registered } }
  effect(fn) { const d = fn(); if (typeof d === 'function') this.effects.push(d); return d }
  dispose() { for (const d of this.effects.splice(0).reverse()) { try { d() } catch {} } }
  on(event, fn) { if (!this.listeners.has(event)) this.listeners.set(event, []); this.listeners.get(event).push(fn); return () => {} }
  get(name) { return name === 'agents' ? { list: () => this.agents } : undefined }
}
function seedExpiredAttempt(dir) {
  const rt = new MissionRuntime({ file: path.join(dir, 'mission', 'events.jsonl'), clock: () => 1000 })
  rt.createMission({ id: 'm1', goal: 'crash recovery' }); rt.acceptPlan('m1', { tasks: [{ id: 'a', goal: 'work', maxAttempts: 2 }] })
  rt.armMission('m1', { expectedRevision: rt.getMission('m1').revision }); rt.startMission('m1', { expectedRevision: rt.getMission('m1').revision })
  const a = rt.claimTask('a', { workerId: 'w', sessionId: 's', missionId: 'm1', ttlMs: 10 })
  return a
}
function tmp(t, prefix) { const dir = fs.mkdtempSync(path.join(os.tmpdir(), `cairnline-startup-${prefix}-`)); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir }

test('plugin apply auto-recovers expired orphan before serving tools (default autoRecoverOnStart true)', (t) => {
  const dir = tmp(t, 'auto'); const seeded = seedExpiredAttempt(dir)
  const ctx = new FakeCtx()
  try {
    apply(ctx, { dataDir: dir, context: { progressiveTools: false }, policy: { ssrfResolveDns: false } })
    const events = fs.readFileSync(path.join(dir, 'mission', 'events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    const orphan = events.find((e) => e.type === 'attempt.orphaned')
    assert.ok(orphan); assert.equal(orphan.data.attemptId, seeded.id); assert.equal(orphan.data.reason, 'lease-expired')
    const ready = [...events].reverse().find((e) => e.type === 'task.ready'); assert.equal(ready.data.taskId, 'a')
  } finally { try { ctx.dispose() } catch {} }
})

test('autoRecoverOnStart:false leaves expired attempts untouched for explicit recover', (t) => {
  const dir = tmp(t, 'off'); const seeded = seedExpiredAttempt(dir)
  const ctx = new FakeCtx()
  try {
    apply(ctx, { dataDir: dir, context: { progressiveTools: false }, policy: { ssrfResolveDns: false }, mission: { autoRecoverOnStart: false } })
    const events = fs.readFileSync(path.join(dir, 'mission', 'events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    assert.ok(!events.some((e) => e.type === 'attempt.orphaned'))
    assert.equal(events.filter((e) => e.type === 'attempt.started').length, 1); assert.equal(events[events.length - 1].type, 'attempt.started')
  } finally { try { ctx.dispose() } catch {} }
})

test('hot reload in the same process does not auto-orphan by default; autoRecoverOnHotReload:true opts in', (t) => {
  const dir = tmp(t, 'reload'); const seeded = seedExpiredAttempt(dir)
  const first = new FakeCtx(); const second = new FakeCtx(); const third = new FakeCtx()
  try {
    apply(first, { dataDir: dir, context: { progressiveTools: false }, policy: { ssrfResolveDns: false }, mission: { autoRecoverOnStart: false } }); first.dispose()
    apply(second, { dataDir: dir, context: { progressiveTools: false }, policy: { ssrfResolveDns: false } }); second.dispose()
    const events = fs.readFileSync(path.join(dir, 'mission', 'events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    assert.ok(!events.some((e) => e.type === 'attempt.orphaned'), 'hot reload must not orphan')
    assert.equal(events.filter((e) => e.type === 'attempt.started').length, 1)
    apply(third, { dataDir: dir, context: { progressiveTools: false }, policy: { ssrfResolveDns: false }, mission: { autoRecoverOnHotReload: true } })
    const after = fs.readFileSync(path.join(dir, 'mission', 'events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    const orphan = after.find((e) => e.type === 'attempt.orphaned'); assert.ok(orphan); assert.equal(orphan.data.attemptId, seeded.id)
  } finally { for (const c of [first, second, third]) { try { c.dispose() } catch {} } }
})
