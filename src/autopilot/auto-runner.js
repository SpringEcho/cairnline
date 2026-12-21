// SPDX-License-Identifier: MIT
// L2 Auto-Pilot execution: after a mission is armed/started, drive its DAG
// automatically through DSH subagent worker + independent evaluator adapters.
// Failures are recorded as attempts/evaluations/proposals by MissionDriver;
// the parent step is never blocked while workers run.
import fs from 'node:fs'
import path from 'node:path'
import { MissionDriver } from '../mission/driver.js'
import { DshSubagentWorkerAdapter, DshSubagentEvaluator } from '../mission/dsh-subagent-adapter.js'

export class AutoPilotRunner {
  constructor({ runtime, dataDir, config = {}, subagentsProvider, proposalPipeline = null, artifacts = null, clock = () => Date.now() } = {}) {
    this.runtime = runtime; this.config = { concurrency: 2, maxSteps: 30, provider: 'spawn', ...config }; this.subagentsProvider = subagentsProvider; this.proposalPipeline = proposalPipeline; this.artifacts = artifacts; this.clock = clock; this.running = new Set(); this.file = path.join(dataDir, 'autopilot', 'runs.jsonl')
  }
  _log(entry) { try { fs.mkdirSync(path.dirname(this.file), { recursive: true }); fs.appendFileSync(this.file, JSON.stringify({ at: new Date(this.clock()).toISOString(), pid: process.pid, ...entry }) + '\n', 'utf8') } catch { /* telemetry is best-effort */ } }
  status() { const runs = []; try { if (fs.existsSync(this.file)) for (const line of fs.readFileSync(this.file, 'utf8').split('\n').filter(Boolean)) { try { runs.push(JSON.parse(line)) } catch {} } } catch {} return { running: [...this.running], runs: runs.slice(-50) } }
  async run(missionId, { parent, signal } = {}) {
    if (!missionId) throw new Error('AutoPilotRunner.run requires missionId'); if (this.running.has(missionId)) return { missionId, status: 'already-running' }
    const subagents = typeof this.subagentsProvider === 'function' ? this.subagentsProvider() : this.subagentsProvider
    if (!subagents || typeof subagents.startActivation !== 'function' || !parent) { this._log({ type: 'run.skipped', missionId, reason: !parent ? 'no-parent-agent' : 'subagents-service-unavailable' }); return { missionId, status: 'skipped', reason: !parent ? 'no-parent-agent' : 'subagents-service-unavailable' } }
    const mission = this.runtime.getMission(missionId); if (!mission) { this._log({ type: 'run.skipped', missionId, reason: 'mission-not-found' }); return { missionId, status: 'skipped', reason: 'mission-not-found' } }
    this.running.add(missionId); this._log({ type: 'run.started', missionId, concurrency: this.config.concurrency, maxSteps: this.config.maxSteps })
    try {
      const worker = new DshSubagentWorkerAdapter({ id: 'cairnline-autopilot-worker', subagents, parent, provider: this.config.provider, label: 'cairnline-autopilot-worker', signal: signal ?? undefined })
      const evaluator = new DshSubagentEvaluator({ id: 'cairnline-autopilot-evaluator', subagents, parent, provider: this.config.provider, label: 'cairnline-autopilot-evaluator', signal: signal ?? undefined, artifacts: this.artifacts })
      const driver = new MissionDriver({ runtime: this.runtime, proposalPipeline: this.proposalPipeline, clock: this.clock })
      const result = await driver.runParallel(missionId, { worker, evaluator, concurrency: Math.max(1, Number(this.config.concurrency) || 2), maxSteps: Math.max(1, Number(this.config.maxSteps) || 30) })
      this._log({ type: 'run.finished', missionId, status: result.status, steps: result.steps, workerRuns: result.workerRuns, evaluations: result.evaluations, retries: result.retries, workerErrors: result.workerErrors, evaluatorErrors: result.evaluatorErrors, maxConcurrent: result.maxConcurrent })
      return result
    } catch (error) { this._log({ type: 'run.error', missionId, error: error?.message ?? String(error) }); throw error } finally { this.running.delete(missionId) }
  }
}
