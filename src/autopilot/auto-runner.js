// SPDX-License-Identifier: MIT
// L2 Auto-Pilot execution: after a mission is armed/started, drive its DAG
// automatically through DSH subagent worker + independent evaluator adapters.
// When the host workspace is a git repo, every attempt runs in its own
// WorktreeManager branch/worktree and passed branches are integrated through
// MergeQueue; failures are recorded as attempts/evaluations/proposals.
import fs from 'node:fs'
import path from 'node:path'
import { MissionDriver } from '../mission/driver.js'
import { DshSubagentWorkerAdapter, DshSubagentEvaluator } from '../mission/dsh-subagent-adapter.js'
import { WorktreeManager, MergeQueue } from '../mission/worktree.js'
import { formatHandoff } from '../mission/handoff.js'

export class AutoPilotRunner {
  constructor({ runtime, dataDir, config = {}, subagentsProvider, proposalPipeline = null, artifacts = null, clock = () => Date.now(), repoDir = null } = {}) {
    this.runtime = runtime; this.dataDir = dataDir; this.config = { concurrency: 2, maxSteps: 30, provider: 'spawn', worktree: true, targetBranch: 'cairnline/autopilot', ...config }; this.subagentsProvider = subagentsProvider; this.proposalPipeline = proposalPipeline; this.artifacts = artifacts; this.clock = clock; this.repoDir = repoDir || config.repoDir || process.cwd(); this.running = new Set(); this.file = path.join(dataDir, 'autopilot', 'runs.jsonl')
  }
  _log(entry) { try { fs.mkdirSync(path.dirname(this.file), { recursive: true }); fs.appendFileSync(this.file, JSON.stringify({ at: new Date(this.clock()).toISOString(), pid: process.pid, ...entry }) + '\n', 'utf8') } catch { /* telemetry is best-effort */ } }
  status() { const runs = []; try { if (fs.existsSync(this.file)) for (const line of fs.readFileSync(this.file, 'utf8').split('\n').filter(Boolean)) { try { runs.push(JSON.parse(line)) } catch {} } } catch {} return { running: [...this.running], runs: runs.slice(-50) } }
  async run(missionId, { parent, signal } = {}) {
    if (!missionId) throw new Error('AutoPilotRunner.run requires missionId'); if (this.running.has(missionId)) return { missionId, status: 'already-running' }
    const subagents = typeof this.subagentsProvider === 'function' ? this.subagentsProvider() : this.subagentsProvider
    if (!subagents || typeof subagents.startActivation !== 'function' || !parent) { this._log({ type: 'run.skipped', missionId, reason: !parent ? 'no-parent-agent' : 'subagents-service-unavailable' }); return { missionId, status: 'skipped', reason: !parent ? 'no-parent-agent' : 'subagents-service-unavailable' } }
    const mission = this.runtime.getMission(missionId); if (!mission) { this._log({ type: 'run.skipped', missionId, reason: 'mission-not-found' }); return { missionId, status: 'skipped', reason: 'mission-not-found' } }
    this.running.add(missionId); this._log({ type: 'run.started', missionId, concurrency: this.config.concurrency, maxSteps: this.config.maxSteps, worktree: this.config.worktree !== false })
    try {
      const taskRefs = new Map(); const attemptWorktrees = new Map(); let worktrees = null; let mergeQueue = null
      if (this.config.worktree !== false) {
        worktrees = new WorktreeManager({ repoDir: this.repoDir, worktreeDir: this.config.worktreeDir || path.join(this.dataDir, 'autopilot', 'worktrees') })
        if (worktrees.isGitRepo()) { mergeQueue = new MergeQueue({ repoDir: this.repoDir, worktreeDir: worktrees.worktreeDir, targetBranch: this.config.targetBranch || 'cairnline/autopilot', baseRef: 'HEAD', queueFile: path.join(this.dataDir, 'autopilot', 'merge-queue.json') }); this._log({ type: 'worktree.enabled', missionId, repoDir: this.repoDir, targetBranch: mergeQueue.targetBranch }) } else { this._log({ type: 'worktree.disabled', missionId, reason: 'not-a-git-repo', repoDir: this.repoDir }); worktrees = null }
      }
      const workerPrompt = (input) => [`You are a Cairnline worker executing mission ${input.missionId}, task ${input.task.id}.`, `Task goal: ${input.task.goal}`, input.cwd ? `Work in this isolated worktree: ${input.cwd}` : 'Work in the current workspace.', 'Run relevant tests/checks for your change. Respond with your final result; include output/checkpoint/handoff when useful.', input.handoff ? `\n${formatHandoff(input.handoff)}` : ''].join('\n')
      const evaluatorPrompt = (input) => { const out = input.attempt?.output ?? null; const wt = out && typeof out === 'object' ? out.worktreePath : null; return [`You are an independent Cairnline evaluator for mission ${input.missionId}, task ${input.task.id}.`, `Task goal: ${input.task.goal}`, wt ? `Worker worktree: ${wt}. Run relevant tests/checks there before judging.` : 'Inspect the worker output and repository evidence before judging.', `Worker output: ${JSON.stringify(out)}`, `Worker handoff: ${JSON.stringify(input.attempt?.handoff ?? null)}`, `Checkpoint: ${JSON.stringify(input.attempt?.checkpoint ?? null)}`, 'Do not trust the worker claim alone; cite actual test command output, diff, commit or file hash as evidence.', 'Return ONLY JSON: {"verdict":"pass"|"fail","evidence":[{"hash":"<actual evidence ref/hash>","note":"..."}],"reason":"..."}', 'A pass requires at least one non-empty real evidence hash; without evidence verdict must be fail.'].join('\n') }
      const dshWorker = new DshSubagentWorkerAdapter({ id: 'cairnline-autopilot-worker', subagents, parent, provider: this.config.provider, label: 'cairnline-autopilot-worker', signal: signal ?? undefined, promptBuilder: workerPrompt, cwdBuilder: async (input) => { if (!worktrees) return undefined; const key = input.attempt?.id ?? input.task.id; if (!attemptWorktrees.has(key)) { const depRefs = (input.task.deps ?? []).map((id) => taskRefs.get(id)?.commit).filter(Boolean); const wt = worktrees.create({ taskId: input.task.id, attemptId: key, baseRef: depRefs.length ? depRefs[depRefs.length - 1] : 'HEAD' }); attemptWorktrees.set(key, wt); this._log({ type: 'worktree.created', missionId, taskId: input.task.id, attemptId: key, path: wt.path, branch: wt.branch, baseRef: wt.baseCommit }) } return attemptWorktrees.get(key).path } })
      const worker = { id: dshWorker.id, run: async (input) => { const result = await dshWorker.run(input); if (worktrees) { const wt = attemptWorktrees.get(input.attempt?.id ?? input.task.id); if (wt) { const committed = worktrees.commitWorktree(wt.path, `cairnline auto ${missionId} ${input.task.id}`); const ref = committed.commit ?? committed.branch; taskRefs.set(input.task.id, { branch: committed.branch, commit: ref }); const baseOut = result.output && typeof result.output === 'object' && !Array.isArray(result.output) ? result.output : { text: result.output ?? '' }; result.output = { ...baseOut, branch: committed.branch, commit: committed.commit, worktreePath: wt.path }; this._log({ type: 'worktree.committed', missionId, taskId: input.task.id, attemptId: input.attempt?.id ?? null, branch: committed.branch, commit: committed.commit, changed: committed.changed }) } } return result } }
      const evaluator = new DshSubagentEvaluator({ id: 'cairnline-autopilot-evaluator', subagents, parent, provider: this.config.provider, label: 'cairnline-autopilot-evaluator', signal: signal ?? undefined, artifacts: this.artifacts, promptBuilder: evaluatorPrompt, cwdBuilder: (input) => input.attempt?.output?.worktreePath || undefined })
      const driver = new MissionDriver({ runtime: this.runtime, proposalPipeline: this.proposalPipeline, clock: this.clock })
      const result = await driver.runParallel(missionId, { worker, evaluator, concurrency: Math.max(1, Number(this.config.concurrency) || 2), maxSteps: Math.max(1, Number(this.config.maxSteps) || 30), mergeQueue })
      this._log({ type: 'run.finished', missionId, status: result.status, steps: result.steps, workerRuns: result.workerRuns, evaluations: result.evaluations, retries: result.retries, workerErrors: result.workerErrors, evaluatorErrors: result.evaluatorErrors, maxConcurrent: result.maxConcurrent, mergeResults: result.mergeResults ?? [], mergePending: result.mergePending ?? 0 })
      return result
    } catch (error) { this._log({ type: 'run.error', missionId, error: error?.message ?? String(error) }); throw error } finally { this.running.delete(missionId) }
  }
}
