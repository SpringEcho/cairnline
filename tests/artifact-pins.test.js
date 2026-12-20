// SPDX-License-Identifier: MIT
// M2 artifact pinning + pin-aware GC tests (ADR-0028).
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ArtifactStore } from '../src/mission/artifacts.js'

function tmp(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `cairnline-artifact-pins-${prefix}-`))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('ArtifactStore pin/unpin persists metadata and reports active/expired pins', (t) => {
  const dir = tmp(t, 'pins'); let now = 1000
  const store = new ArtifactStore({ dir, clock: () => now })
  const a = store.put('alpha'); const b = store.put('beta')
  assert.deepEqual(store.pins(), [])
  const pin = store.pin(a.ref, { owner: 'mission:m1', reason: 'acceptance evidence', expiresAt: 5000 })
  assert.equal(pin.ref, a.ref); assert.equal(pin.owner, 'mission:m1'); assert.equal(pin.reason, 'acceptance evidence'); assert.equal(pin.pinnedAt, 1000); assert.equal(pin.expiresAt, 5000)
  assert.equal(store.isPinned(a.ref), true); assert.equal(store.isPinned(b.ref), false)
  // Persisted: a fresh store instance sees the same pin.
  const reopened = new ArtifactStore({ dir, clock: () => now })
  assert.equal(reopened.isPinned(a.ref), true)
  assert.deepEqual(reopened.pins().map((p) => p.ref), [a.ref])
  assert.equal(reopened.pins({ now: 5000 }).length, 0, 'expiresAt <= now is no longer active')
  assert.equal(reopened.isPinned(a.ref, { now: 5000 }), false)
  assert.equal(reopened.pins({ now: 5000, includeExpired: true }).length, 1)
  assert.equal(reopened.unpin(a.ref), true); assert.equal(reopened.unpin(a.ref), false)
  assert.equal(new ArtifactStore({ dir }).isPinned(a.ref), false)
  // Invalid or missing artifacts cannot be pinned.
  assert.equal(store.pin('not-a-ref', { owner: 'x' }), null)
  assert.equal(store.pin('sha256:' + '0'.repeat(64), { owner: 'x' }), null)
})

test('gc age policy removes unpinned artifacts and skips pinned ones; unpin makes them collectable', (t) => {
  const dir = tmp(t, 'age'); let now = 1000
  const store = new ArtifactStore({ dir, clock: () => now })
  const a = store.put('keep-me'); const b = store.put('collect-me')
  store.pin(a.ref, { owner: 'mission:m1', reason: 'live evidence' })
  now = 100_000
  const first = store.gc({ maxAgeMs: 100, now })
  assert.deepEqual(first.removed, [b.ref])
  assert.deepEqual(first.skippedPinned, [a.ref]); assert.equal(first.skippedPinnedCount, 1)
  assert.equal(first.remainingCount, 1); assert.equal(store.has(a.ref), true); assert.equal(store.has(b.ref), false)
  store.unpin(a.ref)
  const second = store.gc({ maxAgeMs: 100, now })
  assert.deepEqual(second.removed, [a.ref]); assert.equal(second.remainingCount, 0)
})

test('gc byte quota counts pinned bytes and only evicts unpinned artifacts until the quota holds', (t) => {
  const dir = tmp(t, 'quota'); let now = 1000
  const store = new ArtifactStore({ dir, clock: () => now })
  const a = store.put('a'.repeat(100)); now += 1000
  const b = store.put('b'.repeat(100)); now += 1000
  const c = store.put('c'.repeat(100)); now += 1000
  store.pin(a.ref, { owner: 'mission:m1', reason: 'pinned oldest' })
  const dry = store.gc({ maxBytes: 150, now: 5000, dryRun: true })
  assert.deepEqual(dry.removed, [b.ref, c.ref], 'dry run evicts oldest unpinned until pinnedBytes + remaining <= quota')
  assert.equal(store.has(b.ref), true, 'dry run must not delete')
  const real = store.gc({ maxBytes: 150, now: 5000 })
  assert.deepEqual(real.removed, [b.ref, c.ref]); assert.deepEqual(real.skippedPinned, [a.ref])
  assert.equal(store.has(a.ref), true); assert.equal(store.has(b.ref), false); assert.equal(store.has(c.ref), false)
  assert.equal(real.remainingBytes, 100); assert.equal(real.remainingCount, 1)
  // When quota is smaller than pinned bytes alone, nothing more is evicted.
  const tight = store.gc({ maxBytes: 10, now: 5000 })
  assert.deepEqual(tight.removed, []); assert.equal(tight.remainingBytes, 100)
  assert.deepEqual(tight.skippedPinned, [a.ref])
})

test('pinned artifacts reject non-forced delete; force delete removes pin; expired pins stop protecting and are pruned by gc', (t) => {
  const dir = tmp(t, 'delete'); let now = 1000
  const store = new ArtifactStore({ dir, clock: () => now })
  const a = store.put('protected'); store.pin(a.ref, { owner: 'm', expiresAt: 2000 })
  assert.equal(store.delete(a.ref), false); assert.equal(store.has(a.ref), true)
  now = 2000 // expiresAt <= now -> expired, no longer protected
  assert.equal(store.isPinned(a.ref), false)
  const res = store.gc({ maxAgeMs: 0, now })
  assert.deepEqual(res.removed, [a.ref]); assert.equal(store.has(a.ref), false)
  assert.deepEqual(store.pins({ includeExpired: true }), [], 'gc prunes expired pin entries')
  const b = store.put('forced'); store.pin(b.ref, { owner: 'm' })
  assert.equal(store.delete(b.ref), false)
  assert.equal(store.delete(b.ref, { force: true }), true); assert.equal(store.has(b.ref), false)
  assert.equal(store.isPinned(b.ref), false, 'force delete removes the pin entry')
  assert.deepEqual(store.pins({ includeExpired: true }), [])
})
