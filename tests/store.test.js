// SPDX-License-Identifier: MIT
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { JsonlLog, parseJsonlEvents } from '../src/core/jsonl-log.js'
import { SqliteProjection } from '../src/core/sqlite-projection.js'

function tmp(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `cairnline-${prefix}-`))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('JsonlLog appends contiguous events and survives reopen', (t) => {
  const dir = tmp(t, 'log')
  const file = path.join(dir, 'nested', 'events.jsonl')
  let clock = 100
  const log = new JsonlLog(file, { now: () => clock++ })
  const a = log.append('test.one', { a: 1 })
  const b = log.append('test.two', { b: '二' })
  assert.equal(a.seq, 1)
  assert.equal(b.seq, 2)
  assert.equal(log.lastSeq, 2)
  const reopened = new JsonlLog(file)
  const events = reopened.read()
  assert.equal(events.length, 2)
  assert.deepEqual(events[1].data, { b: '二' })
  assert.equal(events[1].seq, 2)
})

test('a partial crash tail is ignored; a corrupt middle line throws', () => {
  const good = '{"seq":1,"id":"a","time":1,"type":"x","data":{}}\n{"seq":2,"id":"b","time":2,"type":"x","data":{}}\n'
  const partial = parseJsonlEvents(good + '{"seq":3,"id":"c"')
  assert.equal(partial.events.length, 2)
  assert.equal(partial.droppedTail, true)
  assert.throws(() => parseJsonlEvents('{oops}\n{"seq":1,"id":"b","time":1,"type":"x","data":{}}\n'), /corrupt JSONL/)
})

test('replaceAll rewrites atomically and updates lastSeq', (t) => {
  const dir = tmp(t, 'replace')
  const log = new JsonlLog(path.join(dir, 'e.jsonl'))
  log.append('x', 1); log.append('x', 2)
  const kept = log.read().slice(0, 1)
  log.replaceAll(kept)
  assert.equal(log.lastSeq, 1)
  assert.equal(new JsonlLog(log.filePath).read().length, 1)
})

test('SQLite projection rebuilds from the JSONL source of truth', (t) => {
  const dir = tmp(t, 'proj')
  const log = new JsonlLog(path.join(dir, 'events.jsonl'))
  log.append('budget.reserved', { n: 1 })
  log.append('budget.settled', { n: 2 })
  log.append('budget.reserved', { n: 3 })
  const dbPath = path.join(dir, 'p.sqlite')
  const projection = new SqliteProjection(dbPath, { log })
  assert.equal(projection.lastSeq(), 3)
  assert.equal(projection.query({ type: 'budget.reserved' }).length, 2)
  assert.deepEqual(projection.query({ sinceSeq: 2 }).map((e) => e.seq), [3])
  // Stale projection: append again without telling the projection, then rebuild.
  log.append('budget.settled', { n: 4 })
  assert.equal(projection.lastSeq(), 3)
  const rebuilt = new SqliteProjection(dbPath, { log })
  assert.equal(rebuilt.lastSeq(), 4)
  assert.equal(rebuilt.query({ type: 'budget.settled' }).length, 2)
  projection.close()
  rebuilt.close()
})
