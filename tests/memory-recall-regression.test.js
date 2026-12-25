// SPDX-License-Identifier: MIT
// Regression: unscoped recall must not build an empty allowedScopes Set, and
// memory.review may only transition records that are actually pending review.
import test from 'node:test'
import assert from 'node:assert/strict'
import { MemoryService } from '../src/memory/memory-service.js'

test('recall without scope returns approved records across scopes', async () => {
  const m = new MemoryService({ clock: () => 1000 })
  const project = await m.remember({ scope: 'project', kind: 'semantic', content: 'QEMU microVM uses Alpine Linux and TCG acceleration', source: 'test' })
  const mission = await m.remember({ scope: 'mission', kind: 'episodic', content: 'shared.txt merge conflict was resolved by the resolver', source: 'test' })
  const globalPending = await m.remember({ scope: 'global', kind: 'semantic', content: 'Prefer small pull requests', source: 'test' })
  assert.equal(globalPending.record.status, 'pending_review')

  const all = await m.recall('QEMU Alpine TCG shared.txt conflict', { maxItems: 10 })
  const ids = all.map((r) => r.id)
  assert.ok(ids.includes(project.record.id), 'project record visible without scope filter')
  assert.ok(ids.includes(mission.record.id), 'mission record visible without scope filter')
  assert.ok(!ids.includes(globalPending.record.id), 'pending global record stays hidden until reviewed')

  // Explicit ScopeFilter shapes keep working.
  const projectOnly = await m.recall('QEMU', { scope: 'project' })
  assert.ok(projectOnly.every((r) => r.scope === 'project' || r.scope === 'global'))
  const scoped = await m.recall('Alpine', { scopes: ['mission'], maxItems: 10 })
  assert.ok(scoped.every((r) => r.scope === 'mission'))
  // Empty scopes array is an explicit filter that admits nothing (not "all").
  assert.equal((await m.recall('Alpine', { scopes: [], maxItems: 10 })).length, 0)
})

test('memory.review only transitions pending_review records', async () => {
  const m = new MemoryService({ clock: () => 1000 })
  const project = await m.remember({ scope: 'project', kind: 'semantic', content: 'already approved project note', source: 'test' })
  assert.equal(project.record.status, 'approved')
  assert.throws(() => m.review(project.record.id, { approved: false }), (err) => err.code === 'MEMORY_NOT_PENDING')
  assert.equal(m.status().approved, 1, 'approved record untouched after rejected review attempt')

  const pending = await m.remember({ scope: 'global', kind: 'semantic', content: 'global candidate needing review', source: 'test' })
  const reviewed = m.review(pending.record.id, { approved: true })
  assert.equal(reviewed.status, 'approved')
  assert.throws(() => m.review(pending.record.id, { approved: false }), (err) => err.code === 'MEMORY_NOT_PENDING')
  assert.equal(m.review('mem_missing', {}), null)
})
