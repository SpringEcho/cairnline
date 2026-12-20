// SPDX-License-Identifier: MIT
// M2 artifact pinning + pin-aware GC fixtures (ADR-0028).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ArtifactStore } from '../../src/mission/artifacts.js'

function tmp(prefix) { return fs.mkdtempSync(path.join(os.tmpdir(), `cairnline-m2-artifact-pins-${prefix}-`)) }
function rm(dir) { try { fs.rmSync(dir, { recursive: true, force: true }) } catch {} }

export default {
  name: 'm2-artifact-pins',
  version: '0.1.0',
  fixtures: [
    {
      id: 'artifact-pin-persist-unpin',
      title: 'pin persists owner/reason/expiry in pins.json across store reopen; expiration is respected; unpin removes protection',
      async run() {
        const dir = tmp('pins')
        try {
          const store = new ArtifactStore({ dir, clock: () => 1000 })
          const a = store.put('alpha'); const b = store.put('beta')
          const pin = store.pin(a.ref, { owner: 'mission:m1', reason: 'acceptance evidence', expiresAt: 5000 })
          const reopened = new ArtifactStore({ dir, clock: () => 1000 })
          const persisted = pin?.owner === 'mission:m1' && pin?.reason === 'acceptance evidence' && pin?.pinnedAt === 1000 && pin?.expiresAt === 5000 && reopened.isPinned(a.ref) === true && reopened.isPinned(b.ref) === false && reopened.pins().length === 1
          const expires = reopened.pins({ now: 5000 }).length === 0 && reopened.isPinned(a.ref, { now: 5000 }) === false && reopened.pins({ now: 5000, includeExpired: true }).length === 1
          const unpinned = reopened.unpin(a.ref) === true && reopened.unpin(a.ref) === false && new ArtifactStore({ dir }).isPinned(a.ref) === false
          const invalid = store.pin('not-a-ref', { owner: 'x' }) === null && store.pin('sha256:' + '0'.repeat(64), { owner: 'x' }) === null
          const pass = persisted && expires && unpinned && invalid
          return { pass, baseline: 'unpinned artifacts can be collected by age/quota; pins have no metadata/persistence', cairnline: `persisted=${persisted}; expiresAtRespected=${expires}; unpinPersisted=${unpinned}; invalidRejected=${invalid}` }
        } finally { rm(dir) }
      },
    },
    {
      id: 'artifact-pin-age-gc',
      title: 'age GC removes unpinned artifact, skips pinned one, and collects it after unpin',
      async run() {
        const dir = tmp('age')
        try {
          let now = 1000
          const store = new ArtifactStore({ dir, clock: () => now })
          const a = store.put('keep-me'); const b = store.put('collect-me')
          store.pin(a.ref, { owner: 'mission:m1', reason: 'live evidence' })
          now = 100_000
          const first = store.gc({ maxAgeMs: 100, now })
          const protectedKept = first.removed.length === 1 && first.removed[0] === b.ref && first.skippedPinned.length === 1 && first.skippedPinned[0] === a.ref && first.remainingCount === 1 && store.has(a.ref) === true && store.has(b.ref) === false
          store.unpin(a.ref)
          const second = store.gc({ maxAgeMs: 100, now })
          const pass = protectedKept && second.removed.length === 1 && second.removed[0] === a.ref && second.remainingCount === 0
          return { pass, baseline: 'age GC deletes evidence still in use', cairnline: `firstRemoved=${first.removed.length} (${first.removed[0] === b.ref ? 'unpinned' : '?'}); skippedPinned=${first.skippedPinnedCount}; afterUnpinRemoved=${second.removed.length}` }
        } finally { rm(dir) }
      },
    },
    {
      id: 'artifact-pin-quota-gc',
      title: 'byte quota counts pinned bytes, evicts only unpinned oldest artifacts, and never evicts pinned even if over quota',
      async run() {
        const dir = tmp('quota')
        try {
          let now = 1000
          const store = new ArtifactStore({ dir, clock: () => now })
          const a = store.put('a'.repeat(100)); now += 1000
          const b = store.put('b'.repeat(100)); now += 1000
          const c = store.put('c'.repeat(100)); now += 1000
          store.pin(a.ref, { owner: 'm', reason: 'pinned oldest' })
          const dry = store.gc({ maxBytes: 150, now: 5000, dryRun: true })
          const dryOk = dry.removed.length === 2 && dry.removed[0] === b.ref && dry.removed[1] === c.ref && store.has(b.ref) === true
          const real = store.gc({ maxBytes: 150, now: 5000 })
          const realOk = real.removed.length === 2 && real.skippedPinned[0] === a.ref && store.has(a.ref) === true && store.has(b.ref) === false && store.has(c.ref) === false && real.remainingBytes === 100 && real.remainingCount === 1
          const tight = store.gc({ maxBytes: 10, now: 5000 })
          const tightOk = tight.removed.length === 0 && tight.remainingBytes === 100 && tight.skippedPinned[0] === a.ref
          const pass = dryOk && realOk && tightOk
          return { pass, baseline: 'quota evicts pinned oldest artifact or ignores pinned bytes', cairnline: `dryRemoved=${dry.removed.length}; realRemoved=${real.removed.length}; remainingBytes=${real.remainingBytes}; tightRemoved=${tight.removed.length}; pinnedKept=${store.has(a.ref)}` }
        } finally { rm(dir) }
      },
    },
    {
      id: 'artifact-pin-delete-expiry-force',
      title: 'pinned artifact rejects non-forced delete; expired pins stop protection and gc prunes them; force delete clears pin',
      async run() {
        const dir = tmp('delete')
        try {
          let now = 1000
          const store = new ArtifactStore({ dir, clock: () => now })
          const a = store.put('protected'); store.pin(a.ref, { owner: 'm', expiresAt: 2000 })
          const rejectDelete = store.delete(a.ref) === false && store.has(a.ref) === true
          now = 2000
          const expired = store.isPinned(a.ref) === false
          const res = store.gc({ maxAgeMs: 0, now })
          const pruned = res.removed.length === 1 && res.removed[0] === a.ref && store.has(a.ref) === false && store.pins({ includeExpired: true }).length === 0
          const b = store.put('forced'); store.pin(b.ref, { owner: 'm' })
          const rejectB = store.delete(b.ref) === false
          const forced = store.delete(b.ref, { force: true }) === true && store.has(b.ref) === false && store.isPinned(b.ref) === false && store.pins({ includeExpired: true }).length === 0
          const pass = rejectDelete && expired && pruned && rejectB && forced
          return { pass, baseline: 'delete ignores pins or leaves stale pin entries', cairnline: `nonForcedRejected=${rejectDelete && rejectB}; expired=${expired}; gcPruned=${pruned}; forceClearedPin=${forced}` }
        } finally { rm(dir) }
      },
    },
  ],
}
