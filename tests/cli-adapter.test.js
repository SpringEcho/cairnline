// SPDX-License-Identifier: MIT
// M3 CLI worker adapter tests (ADR-0035).
import test from 'node:test'
import assert from 'node:assert/strict'
import { CliWorkerAdapter } from '../src/mission/cli-adapter.js'

const input = { missionId: 'm1', task: { id: 't1' }, attempt: { id: 'a1', epoch: 2 }, handoff: { summary: 'prev' } }

test('CliWorkerAdapter passes task/attempt/handoff via CAIRNLINE_INPUT env and parses JSON envelope', async () => {
  const script = "const i=JSON.parse(process.env.CAIRNLINE_INPUT); process.stdout.write(JSON.stringify({output:{seenTask:i.task.id,missionId:i.missionId,epoch:i.attempt.epoch,handoff:i.handoff.summary,worker:process.env.CAIRNLINE_WORKER_ID},handoff:{summary:'from cli'},checkpoint:{step:1}}))"
  const adapter = new CliWorkerAdapter({ id: 'cli-1', command: process.execPath, args: ['-e', script] })
  const result = await adapter.run(input)
  assert.deepEqual(result.output, { seenTask: 't1', missionId: 'm1', epoch: 2, handoff: 'prev', worker: 'cli-1' })
  assert.deepEqual(result.handoff, { summary: 'from cli' }); assert.deepEqual(result.checkpoint, { step: 1 })
  assert.equal(result.raw.exitCode, 0)
})

test('CliWorkerAdapter accepts plain-text stdout as output and empty stdout as null', async () => {
  const plain = await new CliWorkerAdapter({ command: process.execPath, args: ['-e', "process.stdout.write('plain result')"] }).run(input)
  assert.equal(plain.output, 'plain result'); assert.equal(plain.handoff, null); assert.equal(plain.checkpoint, null)
  const empty = await new CliWorkerAdapter({ command: process.execPath, args: ['-e', ''] }).run(input)
  assert.equal(empty.output, null)
})

test('CliWorkerAdapter rejects non-zero exit as transient by default and permanent when configured', async () => {
  const failing = new CliWorkerAdapter({ command: process.execPath, args: ['-e', "process.stderr.write('boom'); process.exit(2)"] })
  await assert.rejects(() => failing.run(input), (e) => e.code === 'CLI_EXIT_NONZERO' && e.exitCode === 2 && e.classification === 'transient' && /boom/.test(e.message))
  const permanent = new CliWorkerAdapter({ command: process.execPath, args: ['-e', 'process.exit(3)'], permanentOnNonZero: true })
  await assert.rejects(() => permanent.run(input), (e) => e.code === 'CLI_EXIT_NONZERO' && e.classification === 'permanent')
})

test('CliWorkerAdapter enforces timeout, kills the child, and reports transient CLI_TIMEOUT', async () => {
  const adapter = new CliWorkerAdapter({ command: process.execPath, args: ['-e', 'setTimeout(()=>{},5000)'], timeoutMs: 60 })
  const started = Date.now()
  await assert.rejects(() => adapter.run(input), (e) => e.code === 'CLI_TIMEOUT' && e.classification === 'transient')
  assert.ok(Date.now() - started < 2000, 'timeout should terminate promptly')
  assert.throws(() => new CliWorkerAdapter({}), /requires command/)
})
