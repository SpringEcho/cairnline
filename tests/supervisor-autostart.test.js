// SPDX-License-Identifier: MIT
// ADR-0047: opt-in plugin supervisor timer auto-start + disposal.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { apply } from '../src/index.js'
class FakeCtx {
  constructor() { this.agents = []; this.listeners = new Map(); this.effects = []; this.tools = { registered: [], register: (tool) => { this.tools.registered.push(tool); return () => {} }, getAll: () => this.tools.registered } }
  effect(fn) { const d = fn(); if (typeof d === 'function') this.effects.push(d); return d }
  dispose() { for (const d of this.effects.splice(0).reverse()) { try { d() } catch {} } }
  on(event, fn) { if (!this.listeners.has(event)) this.listeners.set(event, []); this.listeners.get(event).push(fn); return () => {} }
  get(name) { return name === 'agents' ? { list: () => this.agents } : undefined }
}
function tmp(t, p) { const d = fs.mkdtempSync(path.join(os.tmpdir(), `cairnline-supstart-${p}-`)); t.after(() => { try { fs.rmSync(d, { recursive: true, force: true }) } catch {} }); return d }
function setup(dir, extra) { const ctx = new FakeCtx(); apply(ctx, { dataDir: dir, context: { progressiveTools: false }, policy: { ssrfResolveDns: false }, ...extra }); return ctx }
test('supervisor.autoStart defaults off and adds no timer effect', (t) => {
  const base = setup(tmp(t, 'base')); const baseCount = base.effects.length; base.dispose()
  const dir = tmp(t, 'off'); const off = setup(dir, { mission: { supervisor: {} } }); const explicitOff = setup(tmp(t, 'false'), { mission: { supervisor: { autoStart: false, intervalMs: 50 } } })
  assert.equal(off.effects.length, baseCount); assert.equal(explicitOff.effects.length, baseCount); off.dispose(); explicitOff.dispose()
})
test('supervisor.autoStart:true registers a stoppable background timer effect and disposes cleanly', (t) => {
  const base = setup(tmp(t, 'base2')); const baseCount = base.effects.length; base.dispose()
  const ctx = setup(tmp(t, 'on'), { mission: { supervisor: { autoStart: true, intervalMs: 25 } } })
  assert.equal(ctx.effects.length, baseCount + 1); assert.doesNotThrow(() => ctx.dispose()); assert.equal(ctx.effects.length, 0)
})
