// SPDX-License-Identifier: MIT
// ADR-0094: best-of-N executor — isolated candidate worktrees, verifier
// selection, bounded concurrency/cost, MissionDriver and AutoPilotRunner wiring.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { WorktreeManager } from '../src/mission/worktree.js'
import { BestOfNExecutor } from '../src/mission/best-of-n.js'
import { MissionRuntime } from '../src/mission/runtime.js'
import { MissionDriver } from '../src/mission/driver.js'
import { AutoPilotRunner } from '../src/autopilot/auto-runner.js'

const tempDir = (t, prefix = 'cairnline-bon-') => { const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix)); t.after(() => { try { fs.rmSync(d, { recursive: true, force: true }) } catch {} }); return d }
const makeRepo = (t) => {
  const repo = tempDir(t, 'cairnline-bon-repo-')
  const git = (...args) => { const r = spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd: repo, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr || r.stdout); return r.stdout }
  git('init'); fs.writeFileSync(path.join(repo, 'base.txt'), 'base\n'); git('add', '-A'); git('commit', '-m', 'init')
  return { repo, git }
}
const setupMission = (dir, id, taskId = 'fix') => {
  const rt = new MissionRuntime({ file: path.join(dir, 'mission', 'events.jsonl') })
  rt.createMission({ id, goal: 'make the check pass' })
  rt.acceptPlan(id, { tasks: [{ id: taskId, goal: 'Make check.txt contain the expected value', deps: [] }], expectedRevision: rt.getMission(id).revision })
  rt.armMission(id, { expectedRevision: rt.getMission(id).revision })
  rt.startMission(id, { expectedRevision: rt.getMission(id).revision })
  return rt
}

test('BestOfNExecutor: isolated worktrees, early stop on pass, score-based winner, losing worktree cleanup', async (t) => {
  const { repo, git } = makeRepo(t); const worktrees = new WorktreeManager({ repoDir: repo, worktreeDir: path.join(tempDir(t), 'wt') })
  const worker = { id: 'w', run: async (input) => { fs.writeFileSync(path.join(input.cwd, `candidate-${input.candidate.index}.txt`), `candidate ${input.candidate.index}\n`); await new Promise((r) => setTimeout(r, input.candidate.index === 0 ? 30 : 5)); return { output: { text: `candidate-${input.candidate.index}` }, costMicros: 100 } } }
  const evaluator = { id: 'ev', evaluate: ({ candidate }) => candidate.index === 0 ? { verdict: 'fail', reason: 'check failed', evidence: [{ note: 'check.txt mismatch' }], score: 0.2 } : { verdict: 'pass', reason: 'ok', evidence: [{ hash: `h-${candidate.index}` }], score: candidate.index === 1 ? 0.8 : 0.95 } }
  const executor = new BestOfNExecutor()
  const r = await executor.run({ task: { id: 't1', goal: 'g' }, worker, evaluator, candidates: 3, concurrency: 2, worktrees, stopOnPass: true })
  assert.equal(r.passing, true); assert.equal(r.selected.index, 1); assert.equal(r.selected.verdict, 'pass'); assert.equal(r.selected.score, 0.8)
  assert.equal(r.candidatesStarted, 2, 'third candidate is not launched after a passing batch'); assert.equal(r.stopReason, 'passed-early'); assert.equal(r.exhausted, false)
  assert.equal(r.trials.length, 2)
  const losing = r.trials.find((t) => t.index === 0); assert.equal(losing.worktreePath && fs.existsSync(losing.worktreePath), false, 'losing candidate worktree removed')
  assert.ok(r.selected.worktreePath && fs.existsSync(r.selected.worktreePath), 'winning worktree kept for integration')
  assert.ok(r.selected.branch && r.selected.commit, 'winning candidate committed to a branch')
  assert.ok(fs.existsSync(path.join(r.selected.worktreePath, 'candidate-1.txt')), 'winning worktree contains its own candidate change')
  const branches = git('branch', '--list', 'cairnline/bon-*'); assert.match(branches, new RegExp(r.selected.branch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))); assert.doesNotMatch(branches, new RegExp(losing.branch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), 'losing candidate branch deleted')
  assert.equal(r.spentCostMicros, 200)
})

test('BestOfNExecutor: stopOnPass=false evaluates all candidates and picks highest score; cost cap stops launching', async (t) => {
  const { repo } = makeRepo(t); const worktrees = new WorktreeManager({ repoDir: repo, worktreeDir: path.join(tempDir(t), 'wt') })
  const worker = { id: 'w', run: async (input) => { fs.writeFileSync(path.join(input.cwd, `c${input.candidate.index}.txt`), 'x\n'); return { output: { n: input.candidate.index }, costMicros: 100 } } }
  const evaluator = { id: 'ev', evaluate: ({ candidate }) => candidate.index === 0 ? { verdict: 'fail', reason: 'bad', evidence: [] } : { verdict: 'pass', reason: 'ok', evidence: [{ hash: `h-${candidate.index}` }], score: candidate.index === 1 ? 0.7 : 0.9 } }
  const all = await new BestOfNExecutor().run({ task: { id: 't2', goal: 'g' }, worker, evaluator, candidates: 3, concurrency: 1, worktrees, stopOnPass: false })
  assert.equal(all.candidatesStarted, 3); assert.equal(all.selected.index, 2); assert.equal(all.spentCostMicros, 300); assert.equal(all.exhausted, true)
  assert.equal(fs.existsSync(all.trials[1].worktreePath), false); assert.equal(fs.existsSync(all.trials[0].worktreePath), false); assert.ok(fs.existsSync(all.selected.worktreePath))

  const failing = { id: 'ev', evaluate: () => ({ verdict: 'fail', reason: 'nope', evidence: [] }) }
  const capped = await new BestOfNExecutor().run({ task: { id: 't3', goal: 'g' }, worker, evaluator: failing, candidates: 5, concurrency: 1, worktrees, stopOnPass: false, budget: { maxCostMicros: 150 } })
  assert.equal(capped.candidatesStarted, 2); assert.equal(capped.stopReason, 'cost-cap'); assert.equal(capped.exhausted, false); assert.equal(capped.selected.verdict, 'fail'); assert.equal(capped.trials.every((x) => !x.worktreePath || !fs.existsSync(x.worktreePath)), true, 'failed round cleans all candidate worktrees')
})

test('MissionDriver.runBestOfN records the selected candidate as the authoritative attempt/evaluation and stops after pass', async (t) => {
  const { repo } = makeRepo(t); const dir = tempDir(t); const rt = setupMission(dir, 'm-bon'); const worktrees = new WorktreeManager({ repoDir: repo, worktreeDir: path.join(dir, 'wt') })
  const calls = []
  const worker = { id: 'w-bon', run: async (input) => { calls.push({ feedback: input.verificationFeedback ?? null, index: input.candidate.index }); fs.writeFileSync(path.join(input.cwd, `cand-${input.candidate.index}.txt`), 'ok\n'); return { output: { text: `cand-${input.candidate.index}` }, checkpoint: { sessionSeq: input.candidate.index + 1 }, handoff: { summary: `cand-${input.candidate.index}` } } } }
  const evaluator = { id: 'ev-bon', evaluate: ({ candidate }) => candidate.index === 0 ? { verdict: 'fail', reason: 'check failed: expected 5 got -1', evidence: [{ note: 'check.txt mismatch', category: 'test-failure' }] } : { verdict: 'pass', reason: 'check passed', evidence: [{ hash: 'ev-pass-1', note: 'check ok' }], score: 0.9 } }
  const driver = new MissionDriver({ runtime: rt })
  const res = await driver.runBestOfN('m-bon', { worker, evaluator, candidates: 2, concurrency: 2, worktrees })
  assert.equal(res.status, 'completed'); assert.equal(res.passing, true); assert.equal(res.selected.index, 1); assert.equal(res.verdict, 'pass'); assert.equal(res.candidateRuns, 2)
  assert.equal(rt.listTasks('m-bon')[0].status, 'done')
  const evals = rt.listEvaluations('m-bon'); assert.equal(evals.length, 1); assert.equal(evals[0].verdict, 'pass'); assert.equal(evals[0].evidence[0].hash, 'ev-pass-1')
  const att = rt.getAttempt(res.attemptId); assert.ok(att && att.status === 'settled'); assert.equal(att.output.branch, res.selected.branch); assert.equal(att.output.worktreePath, res.selected.worktreePath)
  assert.deepEqual(att.checkpoint, { sessionSeq: 2 }, 'selected candidate checkpoint preserved by BestOfNExecutor/MissionDriver'); assert.deepEqual(att.handoff, { summary: 'cand-1' })
  assert.equal(calls[0].feedback, null); assert.ok(fs.existsSync(res.selected.worktreePath))
})

test('MissionDriver.runBestOfN failure path feeds the selected failure evidence to the next round', async (t) => {
  const { repo } = makeRepo(t); const dir = tempDir(t); const rt = setupMission(dir, 'm-bon-retry'); const worktrees = new WorktreeManager({ repoDir: repo, worktreeDir: path.join(dir, 'wt') })
  const seen = []
  const worker = { id: 'w', run: async (input) => { seen.push(input.verificationFeedback ?? null); return { output: { candidate: input.candidate.index } } } }
  const failing = { id: 'ev', evaluate: () => ({ verdict: 'fail', reason: 'check.txt missing expected value', evidence: [{ note: 'check.txt: expected 5 got -1', ref: 'test:check.txt' }] }) }
  const passing = { id: 'ev', evaluate: () => ({ verdict: 'pass', reason: 'ok', evidence: [{ hash: 'h-ok' }] }) }
  const driver = new MissionDriver({ runtime: rt })
  const first = await driver.runBestOfN('m-bon-retry', { worker, evaluator: failing, candidates: 2, concurrency: 2, worktrees })
  assert.equal(first.passing, false); assert.equal(first.verdict, 'fail'); assert.equal(rt.listTasks('m-bon-retry')[0].status, 'ready'); assert.equal(rt.listTasks('m-bon-retry')[0].attemptCount, 1)
  assert.ok(seen.every((x) => x === null))
  const second = await driver.runBestOfN('m-bon-retry', { worker, evaluator: passing, candidates: 2, concurrency: 2, worktrees })
  assert.equal(second.passing, true); assert.equal(second.status, 'completed'); assert.equal(rt.listTasks('m-bon-retry')[0].status, 'done')
  const feedback = seen.slice(2); assert.ok(feedback.every((x) => x && x.reason === 'check.txt missing expected value')); assert.equal(feedback[0].evidence[0].note, 'check.txt: expected 5 got -1')
})

test('AutoPilotRunner.runBestOfN runs isolated candidate subagents, merges the verified winner and leaves failures out', async (t) => {
  const { repo, git } = makeRepo(t); const dir = tempDir(t); const rt = setupMission(dir, 'm-auto-bon'); let workerCalls = 0
  const subagents = {
    async startActivation(req) {
      const prompt = (Array.isArray(req.prompt) ? req.prompt.map((b) => b.text ?? '').join('\n') : String(req.prompt ?? ''))
      if (/Cairnline worker/.test(prompt)) { workerCalls++; fs.writeFileSync(path.join(req.cwd, `cand-${workerCalls}.txt`), `candidate ${workerCalls}\n`); return { childId: `w-${workerCalls}`, result: Promise.resolve({ stopReason: 'completed', structured: { output: { text: `candidate ${workerCalls}` } } }), dispose: async () => {} } }
      if (/independent Cairnline evaluator/.test(prompt)) {
        const m = prompt.match(/Worker worktree: (.+?)\. Run relevant/); const base = m ? path.basename(m[1].trim()) : ''; const pass = base.endsWith('-2')
        return { childId: `e-${pass ? 'pass' : 'fail'}`, result: Promise.resolve({ stopReason: 'completed', structured: { verdict: pass ? 'pass' : 'fail', evidence: pass ? [{ hash: 'ev-cand-2', note: 'candidate 2 passes checks' }] : [{ note: 'candidate failed checks' }], reason: pass ? 'verified' : 'failed' } }), dispose: async () => {} }
      }
      throw new Error(`unexpected subagent prompt: ${prompt.slice(0, 80)}`)
    },
  }
  const runner = new AutoPilotRunner({ runtime: rt, dataDir: dir, repoDir: repo, config: { worktree: true, targetBranch: 'cairnline/bon-test', bestOfNCandidates: 2, bestOfNConcurrency: 2 }, subagentsProvider: () => subagents })
  const out = await runner.runBestOfN('m-auto-bon', { parent: { id: 'lead' } })
  assert.equal(out.status, 'completed'); assert.equal(out.rounds.length, 1); const round = out.rounds[0]; assert.equal(round.passing, true); assert.equal(round.selected.index, 1); assert.equal(round.candidatesStarted, 2)
  assert.equal(rt.listTasks('m-auto-bon')[0].status, 'done'); assert.equal(rt.listEvaluations('m-auto-bon')[0].verdict, 'pass')
  assert.ok(out.mergeResults.some((x) => x.status === 'merged'), 'winner branch merged into target branch')
  const show = git('show', 'cairnline/bon-test:cand-2.txt'); assert.match(show, /candidate 2/)
  const missing = spawnSync('git', ['show', 'cairnline/bon-test:cand-1.txt'], { cwd: repo, encoding: 'utf8' }); assert.notEqual(missing.status, 0, 'losing candidate is not merged')
  const tree = git('ls-tree', '-r', '--name-only', 'cairnline/bon-test'); assert.match(tree, /cand-2\.txt/); assert.doesNotMatch(tree, /cand-1\.txt/)
})

test('BestOfNExecutor: stopOnPass=false selects globally highest score across batches (not just last batch)', async (t) => {
  const { repo } = makeRepo(t); const worktrees = new WorktreeManager({ repoDir: repo, worktreeDir: path.join(tempDir(t), 'wt') })
  const scores = [0.95, 0.2, 0.7]
  const worker = { id: 'w', run: async (input) => { fs.writeFileSync(path.join(input.cwd, `c${input.candidate.index}.txt`), 'x\n'); return { output: { n: input.candidate.index }, costMicros: 10 } } }
  const evaluator = { id: 'ev', evaluate: ({ candidate }) => candidate.index === 1 ? { verdict: 'fail', reason: 'bad', evidence: [], score: 0.2 } : { verdict: 'pass', reason: 'ok', evidence: [{ hash: `h-${candidate.index}` }], score: scores[candidate.index] } }
  const r = await new BestOfNExecutor().run({ task: { id: 't-global', goal: 'g' }, worker, evaluator, candidates: 3, concurrency: 1, worktrees, stopOnPass: false })
  assert.equal(r.candidatesStarted, 3); assert.equal(r.selected.index, 0); assert.equal(r.selected.score, 0.95); assert.equal(r.stopReason, 'all-candidates')
  assert.equal(fs.existsSync(r.trials.find((x) => x.index === 2).worktreePath), false, 'lower-scoring passing loser worktree removed')
  assert.ok(fs.existsSync(r.selected.worktreePath))
})

test('MissionDriver.runBestOfN honors budget.maxCandidates and records the winning candidate', async (t) => {
  const { repo } = makeRepo(t); const dir = tempDir(t); const rt = setupMission(dir, 'm-bon-budget'); const worktrees = new WorktreeManager({ repoDir: repo, worktreeDir: path.join(dir, 'wt') })
  const calls = []
  const worker = { id: 'w', run: async (input) => { calls.push(input.candidate.index); fs.writeFileSync(path.join(input.cwd, `cand-${input.candidate.index}.txt`), 'ok\n'); return { output: { n: input.candidate.index } } } }
  const evaluator = { id: 'ev', evaluate: () => ({ verdict: 'pass', reason: 'ok', evidence: [{ hash: 'h-budget' }], score: 1 }) }
  const res = await new MissionDriver({ runtime: rt }).runBestOfN('m-bon-budget', { worker, evaluator, candidates: 3, concurrency: 2, budget: { maxCandidates: 1 }, worktrees })
  assert.equal(res.candidateRuns, 1); assert.equal(res.candidatesStarted, 1); assert.equal(res.selected.index, 0); assert.equal(res.passing, true); assert.equal(res.status, 'completed')
  assert.deepEqual(calls, [0], 'only one candidate launched under budget.maxCandidates=1'); assert.equal(rt.listEvaluations('m-bon-budget').length, 1)
})

test('BestOfNExecutor: one candidate worktree creation failure becomes a failed trial instead of crashing the round', async (t) => {
  const { repo } = makeRepo(t); const worktrees = new WorktreeManager({ repoDir: repo, worktreeDir: path.join(tempDir(t), 'wt') })
  const realCreate = worktrees.create.bind(worktrees); let creates = 0
  worktrees.create = (spec) => { creates++; if (creates === 2) throw new Error('simulated worktree create failure'); return realCreate(spec) }
  const seen = []
  const worker = { id: 'w', run: async (input) => { seen.push(input.candidate.index); fs.writeFileSync(path.join(input.cwd, `c-${input.candidate.index}.txt`), 'ok\n'); return { output: { n: input.candidate.index } } } }
  const evaluator = { id: 'ev', evaluate: () => ({ verdict: 'pass', reason: 'ok', evidence: [{ hash: 'h' }], score: 1 }) }
  const r = await new BestOfNExecutor().run({ task: { id: 't-create-fail', goal: 'g' }, worker, evaluator, candidates: 2, concurrency: 2, worktrees, stopOnPass: true })
  assert.equal(r.candidatesStarted, 2); assert.equal(r.passing, true); assert.equal(r.selected.index, 0)
  const failed = r.trials.find((x) => x.index === 1); assert.ok(failed); assert.equal(failed.verdict, 'fail'); assert.match(failed.workerError, /worktree create failed: simulated worktree create failure/)
  assert.deepEqual(seen, [0], 'worker only runs for the candidate whose worktree was created')
  assert.equal(r.passing, true); assert.ok(fs.existsSync(r.selected.worktreePath))
})

test('MissionDriver.runBestOfN reports accurate workerRuns/evaluations when a candidate worktree creation fails', async (t) => {
  const { repo } = makeRepo(t); const dir = tempDir(t); const rt = setupMission(dir, 'm-bon-accounting'); const worktrees = new WorktreeManager({ repoDir: repo, worktreeDir: path.join(dir, 'wt') })
  const realCreate = worktrees.create.bind(worktrees); let creates = 0
  worktrees.create = (spec) => { creates++; if (creates === 2) throw new Error('boom'); return realCreate(spec) }
  let workerCalls = 0; let evalCalls = 0
  const worker = { id: 'w', run: async (input) => { workerCalls++; fs.writeFileSync(path.join(input.cwd, `c-${input.candidate.index}.txt`), 'ok\n'); return { output: { n: input.candidate.index } } } }
  const evaluator = { id: 'ev', evaluate: () => { evalCalls++; return { verdict: 'pass', reason: 'ok', evidence: [{ hash: 'h' }], score: 1 } } }
  const res = await new MissionDriver({ runtime: rt }).runBestOfN('m-bon-accounting', { worker, evaluator, candidates: 2, concurrency: 2, worktrees })
  assert.equal(res.passing, true); assert.equal(res.selected.index, 0)
  assert.equal(res.workerRuns, 1); assert.equal(res.evaluations, 1); assert.equal(res.feedbackDeliveries, 0)
  assert.equal(workerCalls, 1); assert.equal(evalCalls, 1)
  const passed = res.trials.find((x) => x.index === 0); assert.equal(passed.workerCalled, true); assert.equal(passed.evaluated, true)
  const failed = res.trials.find((x) => x.index === 1); assert.equal(failed.verdict, 'fail'); assert.equal(failed.workerCalled, false); assert.equal(failed.evaluated, false)
})
