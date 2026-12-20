// SPDX-License-Identifier: MIT
// M3 CLI worker adapter fixtures (ADR-0035).
import { CliWorkerAdapter } from '../../src/mission/cli-adapter.js'
const input = { missionId: 'm1', task: { id: 't1' }, attempt: { id: 'a1', epoch: 2 }, handoff: { summary: 'prev' } }

export default {
  name: 'm3-cli-adapter', version: '0.1.0',
  fixtures: [
    {
      id: 'cli-adapter-json-envelope',
      title: 'CLI adapter passes task/attempt/handoff via CAIRNLINE_INPUT env and parses JSON output/handoff/checkpoint',
      async run() {
        const script = "const i=JSON.parse(process.env.CAIRNLINE_INPUT); process.stdout.write(JSON.stringify({output:{seenTask:i.task.id,missionId:i.missionId,epoch:i.attempt.epoch,handoff:i.handoff.summary,worker:process.env.CAIRNLINE_WORKER_ID},handoff:{summary:'from cli'},checkpoint:{step:1}}))"
        const r = await new CliWorkerAdapter({ id: 'cli-1', command: process.execPath, args: ['-e', script] }).run(input)
        const pass = r.output?.seenTask === 't1' && r.output?.missionId === 'm1' && r.output?.epoch === 2 && r.output?.handoff === 'prev' && r.output?.worker === 'cli-1' && r.handoff?.summary === 'from cli' && r.checkpoint?.step === 1 && r.raw.exitCode === 0
        return { pass, baseline: 'only in-process function/DSH workers exist', cairnline: `output=${JSON.stringify(r.output)}; handoff=${JSON.stringify(r.handoff)}; exit=${r.raw.exitCode}` }
      },
    },
    {
      id: 'cli-adapter-plain-and-empty',
      title: 'Plain-text stdout becomes output; empty stdout becomes null',
      async run() {
        const plain = await new CliWorkerAdapter({ command: process.execPath, args: ['-e', "process.stdout.write('plain result')"] }).run(input)
        const empty = await new CliWorkerAdapter({ command: process.execPath, args: ['-e', ''] }).run(input)
        const pass = plain.output === 'plain result' && plain.handoff === null && plain.checkpoint === null && empty.output === null
        return { pass, baseline: 'non-JSON CLI output rejected', cairnline: `plain="${plain.output}"; emptyOutput=${empty.output}` }
      },
    },
    {
      id: 'cli-adapter-exit-classification',
      title: 'Non-zero exit rejects CLI_EXIT_NONZERO as transient by default and permanent when configured',
      async run() {
        let transientOk = false; let permanentOk = false
        try { await new CliWorkerAdapter({ command: process.execPath, args: ['-e', "process.stderr.write('boom'); process.exit(2)"] }).run(input) } catch (e) { transientOk = e.code === 'CLI_EXIT_NONZERO' && e.exitCode === 2 && e.classification === 'transient' && /boom/.test(e.message) }
        try { await new CliWorkerAdapter({ command: process.execPath, args: ['-e', 'process.exit(3)'], permanentOnNonZero: true }).run(input) } catch (e) { permanentOk = e.code === 'CLI_EXIT_NONZERO' && e.classification === 'permanent' }
        let invalid = false; try { new CliWorkerAdapter({}) } catch { invalid = true }
        return { pass: transientOk && permanentOk && invalid, baseline: 'exit codes cannot be mapped to retryable/permanent or missing command not validated', cairnline: `transient=${transientOk}; permanentByOption=${permanentOk}; missingCommandRejected=${invalid}` }
      },
    },
    {
      id: 'cli-adapter-timeout',
      title: 'Timed-out CLI process is killed and rejected as transient CLI_TIMEOUT',
      async run() {
        const started = Date.now(); let timeoutOk = false
        try { await new CliWorkerAdapter({ command: process.execPath, args: ['-e', 'setTimeout(()=>{},5000)'], timeoutMs: 60 }).run(input) } catch (e) { timeoutOk = e.code === 'CLI_TIMEOUT' && e.classification === 'transient' }
        const elapsed = Date.now() - started; const pass = timeoutOk && elapsed < 2000
        return { pass, baseline: 'hung external worker blocks a pipeline indefinitely', cairnline: `code=CLI_TIMEOUT; elapsedMs=${elapsed}` }
      },
    },
  ],
}
