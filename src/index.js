// SPDX-License-Identifier: MIT
// Cairnline DSH bundle entry (M1 / 0.1.0-alpha).
// Wires budget ledger, CJK-aware token accounting, progressive tool
// disclosure, declarative policy + approval memory + SSRF guard into DSH
// through public extension points only (no core fork, no install patching).

import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { lookup as dnsLookup } from 'node:dns/promises'
import { JsonlLog } from './core/jsonl-log.js'
import { SqliteProjection } from './core/sqlite-projection.js'
import { BudgetLedger } from './budget/ledger.js'
import { missionAccountId } from './budget/mission.js'
import { MissionBudgetCoordinator } from './runtime/mission-budget.js'
import { MissionRuntime } from './mission/runtime.js'
import { acquireInstanceLock } from './core/instance-lock.js'
import { createQemuIsolation } from './mission/qemu-container.js'
import { createLocalModelRuntime } from './mission/local-model.js'
import { selectDshModelTier } from './mission/model-tiers.js'
import { buildMissionCompaction } from './mission/structured-compactor.js'
import { buildDashboardState, createDashboardServer } from './ui/dashboard.js'
import { MemoryService } from './memory/memory-service.js'
import { ProposalPipeline } from './learning/proposals.js'
import { materializeAccepted } from './learning/proposal-materializer.js'
import { createProposalChangeset } from './learning/proposal-changeset.js'
import { NeuralLocalEmbedding } from './memory/neural-embedding.js'
import { LocalHashEmbedding, ExternalEmbeddingAdapter } from './memory/embeddings.js'
import { SqliteMemoryIndex } from './memory/sqlite-memory-index.js'
import { SqliteVectorIndex } from './memory/sqlite-vector-index.js'
import { MissionSupervisor } from './mission/supervisor.js'
import { createToolEffectInterceptor } from './mission/tool-effect-interceptor.js'
import { assertWorkflowAuthorized, deniedToolsForAgent } from './mission/workflow-authorization.js'
import { TokenEstimator, UsageCalibrator } from './context/tokenizer.js'
import { PolicyEngine } from './policy/engine.js'
import { GrantStore } from './policy/grants.js'
import { normalizeConfig, DEFAULT_CORE_TOOLS, TOOL_PRESET_OPTIONAL } from './config.js'
import { DshToolExposure } from './runtime/dsh-tool-exposure.js'
import { compactSkillCatalogMessages } from './context/skill-catalog.js'
import { AdaptiveCalibration } from './context/calibration.js'
import { AutoPilot, buildAutoPilotInjection } from './autopilot/auto-pilot.js'
import { AutoPilotRunner } from './autopilot/auto-runner.js'

export const name = 'cairnline'
export const inject = ['tools', 'subagents']
const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

export { normalizeConfig, defaultConfig, DEFAULT_CORE_TOOLS, TOOL_PRESET_OPTIONAL, PRESET_NAMES } from './config.js'
export { JsonlLog, parseJsonlEvents } from './core/jsonl-log.js'
export { SqliteProjection } from './core/sqlite-projection.js'
export { BudgetLedger, splitLimits, normalizeLimits } from './budget/ledger.js'
export { PriceTable } from './budget/pricing.js'
export { missionAccountId, openMissionAccount, openMissionChild, openSessionUnderMission } from './budget/mission.js'
export { MissionBudgetCoordinator } from './runtime/mission-budget.js'
export { MissionRuntime } from './mission/runtime.js'
export { AutoPilot, detectLongTask, buildAutoPlan, buildAutoPilotInjection, decideOrchestration } from './autopilot/auto-pilot.js'
export { AutoPilotRunner } from './autopilot/auto-runner.js'
export { EffectLedger, runToolEffect } from './mission/effect-ledger.js'
export { MissionDriver, FunctionWorkerAdapter, FunctionEvaluator } from './mission/driver.js'
export { BestOfNExecutor } from './mission/best-of-n.js'
export { ArtifactStore, normalizeArtifactRef } from './mission/artifacts.js'
export { buildHandoff, formatHandoff } from './mission/handoff.js'
export { DshSubagentWorkerAdapter, DshSubagentEvaluator } from './mission/dsh-subagent-adapter.js'
export { verifyGitCommit, resolveGitHead, workspaceVerifier } from './mission/workspace.js'
export { createToolEffectInterceptor, defaultSideEffectForTool } from './mission/tool-effect-interceptor.js'
export { MissionSupervisor } from './mission/supervisor.js'
export { buildStructuredCompaction, buildMissionCompaction } from './mission/structured-compactor.js'
export { buildDashboardState, renderDashboardHtml, createDashboardServer } from './ui/dashboard.js'
export { WorktreeManager, MergeQueue } from './mission/worktree.js'
export { CliWorkerAdapter } from './mission/cli-adapter.js'
export { ContainerBackend, probeContainerRuntime, CONTAINER_BLOCKED_CODE } from './mission/container.js'
export { ContainerWorkerAdapter } from './mission/container-worker.js'
export { QemuContainerBackend, QemuContainerWorkerAdapter, QemuWorktreeWorkerAdapter, minirootfsToCpio, QEMU_BLOCKED_CODE, verifyQemuBundle, collectWorktreeFiles, applyWorktreeFiles, createQemuIsolation } from './mission/qemu-container.js'
export { LlamaCliModelAdapter, LOCAL_MODEL_BLOCKED_CODE, createLocalModelRuntime } from './mission/local-model.js'
export { MemoryService, MEMORY_SENSITIVE_CODE, containsSensitive } from './memory/memory-service.js'
export { LocalHashEmbedding, ExternalEmbeddingAdapter, cosineSimilarity, tokenize, createEmbeddingService } from './memory/embeddings.js'
export { MemcoreBridge } from './memory/memcore-bridge.js'
export { NeuralLocalEmbedding, EMBEDDING_MODEL_UNAVAILABLE_CODE } from './memory/neural-embedding.js'
export { SqliteMemoryIndex } from './memory/sqlite-memory-index.js'
export { SqliteVectorIndex } from './memory/sqlite-vector-index.js'
export { ProposalPipeline, classifyFailure, proposalKindFor, FAILURE_CATEGORIES } from './learning/proposals.js'
export { materializeAccepted, MATERIALIZE_KINDS } from './learning/proposal-materializer.js'
export { createProposalChangeset } from './learning/proposal-changeset.js'
export { evaluateRegressionGate, assertRegressionGate, DEFAULT_REGRESSION_THRESHOLDS } from './eval/regression-gate.js'
export { TieredModelRouter, TIER_ORDER, MODEL_BUDGET_BLOCKED_CODE, MODEL_DEGRADATION_REQUIRED_CODE, selectDshModelTier } from './mission/model-tiers.js'
export { JsonlOutbox, HttpNotifier, CompositeNotifier } from './mission/notifier.js'
export { acquireInstanceLock, readInstanceLock, INSTANCE_LOCKED_CODE } from './core/instance-lock.js'
export { ModelRouter, MODEL_UNAVAILABLE_CODE } from './mission/model-router.js'
export { HttpModelAdapter } from './mission/model-client.js'
export { authorizeWorkflowAction, assertWorkflowAuthorized, workflowCallerRole, DEFAULT_WORKFLOW_ACTION_ROLES, deniedToolsForAgent, DEFAULT_EVALUATOR_DENIED_TOOLS } from './mission/workflow-authorization.js'
export { TokenEstimator, UsageCalibrator, cjkAwareCount, naiveCount } from './context/tokenizer.js'
export { AdaptiveCalibration } from './context/calibration.js'
export { selectToolsForQuery, searchTools, queryTerms } from './context/tool-catalog.js'
export { compactSkillCatalog, selectSkills, renderCompactSkillIndex } from './context/skills.js'
export { compactSkillCatalogMessages, renderCompactSkillCatalogText } from './context/skill-catalog.js'
export { checkUrl, checkUrlStatic, classifyIp, classifyIPv4, classifyIPv6, expandIPv6 } from './policy/ssrf.js'
export { PolicyEngine, ruleMatches } from './policy/engine.js'
export { GrantStore } from './policy/grants.js'

function defaultDataDir() {
  const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  return path.join(home, 'cairnline')
}

/** @param {string|undefined} sessionId */
function accountIdFor(sessionId) {
  return sessionId ? `session:${sessionId}` : 'shared'
}

/**
 * Route auxiliary model calls (auto-review, session-title, ...) to a separate
 * account so they cannot drain the conversation budget or trip its breaker.
 * @param {string|undefined} sessionId
 * @param {string|undefined} purpose
 * @param {any} config
 */
function accountForCall(sessionId, purpose, config) {
  const base = accountIdFor(sessionId)
  if (!sessionId || !purpose || purpose === 'conversation') return base
  const purposes = config.budget.auxiliaryPurposes ?? []
  const auxiliary = purposes.includes('*') || purposes.includes(String(purpose))
  return auxiliary ? `${base}:aux` : base
}

/**
 * Tool definitions are plain DSH-compatible objects; no runtime import of
 * `@deepseek-ai/*` packages keeps the bundle independent of install layout.
 */
function toolDefinitions(ctx, deps) {
  const { ledger, exposure, config, missionCoordinator, missionRuntime, memory, proposals, isolation, autoPilotRunner = null, autoPilot = null, dataDir } = deps

  const toolSearch = {
    name: 'cairnline_tool_search',
    description: 'Search the tool catalog by intent and return hidden tool names with one-line descriptions. Use when you need a capability that is not currently visible. This does not activate tools; call cairnline_tool_activate with the names you need.',
    host: 'independent',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: { query: { type: 'string', description: 'Natural-language description of the capability you need.' } },
      required: ['query'],
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          results: { type: 'array', items: { type: 'object', additionalProperties: false, properties: { name: { type: 'string' }, description: { type: 'string' }, score: { type: 'number' } }, required: ['name', 'description', 'score'] } },
          active: { type: 'array', items: { type: 'string' } },
        },
        required: ['results', 'active'],
      },
      render: (_args, value) => [{ type: 'text', text: value.results.length === 0 ? 'No matching hidden tools.' : value.results.map((r) => `${r.name} — ${r.description}`).join('\n') }],
    },
    async execute(args, exec) {
      if (!exec.agent) throw new Error('cairnline_tool_search requires an owning agent session')
      return exposure.search(exec.agent, String(args?.query ?? ''))
    },
  }

  const toolActivate = {
    name: 'cairnline_tool_activate',
    description: 'Activate one or more hidden tools by name so their full schemas become callable in this session. Use names returned by cairnline_tool_search.',
    host: 'independent',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: { names: { type: 'array', items: { type: 'string' }, description: 'Tool names to activate.' } },
      required: ['names'],
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          ok: { type: 'boolean' }, added: { type: 'array', items: { type: 'string' } }, unknown: { type: 'array', items: { type: 'string' } }, active: { type: 'array', items: { type: 'string' } },
        },
        required: ['ok', 'added', 'unknown', 'active'],
      },
      render: (_args, value) => [{ type: 'text', text: value.added.length ? `Activated: ${value.added.join(', ')}` : 'No new tools activated.' + (value.unknown.length ? ` Unknown: ${value.unknown.join(', ')}` : '') }],
    },
    async execute(args, exec) {
      if (!exec.agent) throw new Error('cairnline_tool_activate requires an owning agent session')
      const result = exposure.activate(exec.agent, Array.isArray(args?.names) ? args.names : [])
      return { ok: result.ok, added: result.added, unknown: result.unknown, active: result.active }
    },
  }

  const missionTool = {
    name: 'cairnline_mission',
    description: 'Create or bind a Cairnline mission budget envelope (mission:<id>:total), set its limits, or inspect its rolled-up status.',
    host: 'independent',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        action: { type: 'string', enum: ['create', 'bind', 'limits', 'status'] },
        missionId: { type: 'string' },
        sessionId: { type: 'string', description: 'Session to bind (defaults to the calling agent session for action=bind).' },
        role: { type: 'string', description: 'execution (default) or evaluation' },
        limits: { type: 'object', additionalProperties: { type: 'number' } },
        reason: { type: 'string' },
      },
      required: ['action', 'missionId'],
    },
    output: {
      schema: { type: 'object', additionalProperties: false, properties: { ok: { type: 'boolean' }, summary: { type: 'string' } }, required: ['ok', 'summary'] },
      render: (_args, value) => [{ type: 'text', text: value.summary }],
    },
    async execute(args, exec) {
      const action = String(args?.action ?? '')
      const missionId = String(args?.missionId ?? '').trim()
      if (!missionId) throw new Error('cairnline_mission requires missionId')
      if (action === 'create') {
        const result = missionCoordinator.createMission(missionId, args?.limits !== undefined ? { limits: args.limits } : {})
        return { ok: true, summary: `mission created: ${result.accountId} limits=${JSON.stringify(result.limits)}` }
      }
      if (action === 'bind') {
        const sessionId = args?.sessionId ?? exec.agent?.session?.id
        if (!sessionId) throw new Error('cairnline_mission bind requires sessionId or an owning agent session')
        const result = missionCoordinator.bindSession(missionId, String(sessionId), {
          role: args?.role ?? 'execution',
          ...(args?.limits !== undefined ? { limits: args.limits } : {}),
        })
        return { ok: true, summary: `bound ${result.sessionAccountId} (${result.role}) under ${result.parentId}` }
      }
      if (action === 'limits') {
        const status = missionCoordinator.setLimits(missionId, args?.limits ?? {}, { reason: args?.reason })
        return { ok: true, summary: `mission limits updated: ${JSON.stringify(status.limits)}` }
      }
      if (action === 'status') {
        const status = missionCoordinator.status(missionId)
        return { ok: true, summary: `missionAccount=${status.accountId}\ntokensIn settled/reserved/remaining: ${status.settled.tokensIn}/${status.reserved.tokensIn}/${status.remaining.tokensIn ?? 'unlimited'}\ncostMicros (${ledger.prices.currency} micros): ${status.settled.costMicros}/${status.remaining.costMicros ?? 'unlimited'}\npressure=${(status.pressure * 100).toFixed(1)}% soft=${status.softExceeded} hard=${status.hardExceeded}` }
      }
      throw new Error(`cairnline_mission: unknown action ${action}`)
    },
  }

  const workflowTool = {
    name: 'cairnline_workflow',
    description: 'Drive a Cairnline MissionRuntime workflow: create a mission, accept a task plan, arm/start/claim/submit/evaluate/status/cancel/recover. claim with the calling session binds it to the active attempt for automatic tool-effect recording.',
    host: 'independent',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        action: { type: 'string', enum: ['create', 'plan', 'arm', 'start', 'resume', 'claim', 'submit', 'evaluate', 'status', 'cancel', 'recover', 'list', 'drive', 'auto', 'confirm'] },
        missionId: { type: 'string' }, goal: { type: 'string' }, limits: { type: 'object', additionalProperties: { type: 'number' } },
        tasks: { type: 'array', items: { type: 'object', additionalProperties: true } },
        expectedRevision: { type: 'number' }, taskId: { type: 'string' }, attemptId: { type: 'string' },
        epoch: { type: 'number' }, workerId: { type: 'string' }, sessionId: { type: 'string' }, ttlMs: { type: 'number' },
        output: {}, checkpoint: { type: 'object', additionalProperties: true }, handoff: { type: 'object', additionalProperties: true },
        verdict: { type: 'string', enum: ['pass', 'fail'] }, evidence: { type: 'array', items: { type: 'object', additionalProperties: true } },
        evaluatorId: { type: 'string' }, evaluatorSessionId: { type: 'string' }, reason: { type: 'string' }, now: { type: 'number' },
      },
      required: ['action'],
    },
    output: {
      schema: { type: 'object', additionalProperties: false, properties: { ok: { type: 'boolean' }, summary: { type: 'string' } }, required: ['ok', 'summary'] },
      render: (_args, value) => [{ type: 'text', text: value.summary }],
    },
    async execute(args, exec) {
      const action = String(args?.action ?? '')
      assertWorkflowAuthorized({ action, exec, config, coordinator: missionCoordinator })
      const missionId = args?.missionId ? String(args.missionId) : ''
      const summary = (state) => {
        if (!state) return `mission not found: ${missionId}`
        const m = state.mission
        return `mission=${m.id} status=${m.status}${m.blockedReason ? ` blockedReason=${m.blockedReason}` : ''} revision=${m.revision} planVersion=${m.planVersion}\ntasks=${state.tasks.map((t) => `${t.id}:${t.status}@${t.attemptCount}`).join(', ') || '(none)'}\nattempts=${state.attempts.map((a) => `${a.id}:${a.taskId}:e${a.epoch}:${a.status}:${a.sessionId ?? '-'}`).join(', ') || '(none)'}\nevaluations=${state.evaluations.length}`
      }
      if (action === 'list') {
        const missions = missionRuntime.listMissions().map((m) => `${m.id}:${m.status}:r${m.revision}`).join(', ') || '(none)'
        return { ok: true, summary: `missions=${missions}` }
      }
      if (action === 'create') {
        const m = missionRuntime.createMission({ id: missionId, goal: args?.goal ?? '', limits: args?.limits })
        return { ok: true, summary: `created ${summary(missionRuntime.getState(m.id))}` }
      }
      if (action === 'plan') {
        const state = missionRuntime.acceptPlan(missionId, { tasks: args?.tasks ?? [], planVersion: args?.planVersion, expectedRevision: args?.expectedRevision })
        return { ok: true, summary: summary(state) }
      }
      if (action === 'arm') {
        missionRuntime.armMission(missionId, { expectedRevision: args?.expectedRevision })
        return { ok: true, summary: summary(missionRuntime.getState(missionId)) }
      }
      if (action === 'start') {
        missionRuntime.startMission(missionId, { expectedRevision: args?.expectedRevision })
        return { ok: true, summary: summary(missionRuntime.getState(missionId)) }
      }
      if (action === 'resume') {
        missionRuntime.resumeMission(missionId, { expectedRevision: args?.expectedRevision })
        return { ok: true, summary: summary(missionRuntime.getState(missionId)) }
      }
      if (action === 'claim') {
        const sid = args?.sessionId ?? exec.agent?.session?.id
        if (!sid) throw new Error('cairnline_workflow claim requires a session id or owning agent session')
        const attempt = missionRuntime.claimTask(String(args?.taskId ?? ''), {
          workerId: String(args?.workerId ?? 'agent'), sessionId: String(sid), missionId: missionId || undefined, ttlMs: args?.ttlMs,
        })
        return { ok: true, summary: `claimed task=${attempt.taskId} attempt=${attempt.id} epoch=${attempt.epoch} session=${attempt.sessionId} leaseExpiresAt=${attempt.leaseExpiresAt}` }
      }
      if (action === 'submit') {
        const attempt = missionRuntime.submitAttempt(String(args?.attemptId ?? ''), {
          epoch: Number(args?.epoch), output: args?.output ?? null, checkpoint: args?.checkpoint ?? null, handoff: args?.handoff ?? null,
        })
        return { ok: true, summary: `submitted attempt=${attempt.id} status=${attempt.status} task=${attempt.taskId}` }
      }
      if (action === 'evaluate') {
        const evaluation = missionRuntime.recordEvaluation(String(args?.taskId ?? ''), {
          attemptId: String(args?.attemptId ?? ''), epoch: Number(args?.epoch), evaluatorId: String(args?.evaluatorId ?? 'evaluator'),
          verdict: args?.verdict, evidence: args?.evidence ?? [], reason: args?.reason ?? '', missionId: missionId || undefined,
          evaluatorSessionId: args?.evaluatorSessionId ? String(args.evaluatorSessionId) : null,
        })
        return { ok: true, summary: `evaluation ${evaluation.evaluationId} task=${evaluation.taskId} verdict=${evaluation.verdict}` }
      }
      if (action === 'cancel') {
        missionRuntime.cancelMission(missionId, { expectedRevision: args?.expectedRevision, reason: args?.reason ?? 'cancelled' })
        return { ok: true, summary: summary(missionRuntime.getState(missionId)) }
      }
      if (action === 'recover') {
        const result = missionRuntime.recoverOrphans({ now: args?.now, missionId: missionId || null })
        return { ok: true, summary: `recovered=${result.recovered} attempts=${result.attemptIds.join(',') || '(none)'} effects.unknown=${result.effects?.unknown?.length ?? 0} effects.retryable=${result.effects?.retryable?.length ?? 0}` }
      }
      if (action === 'status') {
        return { ok: true, summary: summary(missionRuntime.getState(missionId)) }
      }
      if (action === 'drive') {
        if (!autoPilotRunner) throw new Error('cairnline_workflow drive: AutoPilotRunner unavailable')
        const result = await autoPilotRunner.run(missionId, { parent: exec.agent })
        return { ok: true, summary: `auto-pilot drive mission=${missionId} status=${result.status} workerRuns=${result.workerRuns ?? 0} evaluations=${result.evaluations ?? 0} retries=${result.retries ?? 0} reason=${result.reason ?? '-'}` }
      }
      if (action === 'auto') {
        if (!autoPilot) throw new Error('cairnline_workflow auto: AutoPilot unavailable')
        const goal = String(args?.goal ?? ''); if (!goal.trim()) throw new Error('cairnline_workflow auto requires goal')
        const sessionId = String(args?.sessionId ?? exec.agent?.session?.id ?? 'default'); const result = autoPilot.observe([{ id: `auto-${Date.now()}`, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: goal }] }], { sessionId })
        return { ok: true, summary: `auto-pilot action=${result.action} mission=${result.missionId ?? '-'}${result.notice ? `\n${result.notice}` : ''}` }
      }
      if (action === 'confirm') {
        if (!autoPilot) throw new Error('cairnline_workflow confirm: AutoPilot unavailable')
        const sessionId = String(args?.sessionId ?? exec.agent?.session?.id ?? 'default'); const result = autoPilot.observe([{ id: `confirm-${Date.now()}`, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '确认执行' }] }], { sessionId })
        if ((result.action === 'started' || result.action === 'auto-started') && result.missionId && autoPilotRunner) autoPilotRunner.run(result.missionId, { parent: exec.agent }).catch(() => {})
        return { ok: true, summary: `auto-pilot confirm action=${result.action} mission=${result.missionId ?? '-'}${result.notice ? `\n${result.notice}` : ''}` }
      }
      throw new Error(`cairnline_workflow: unknown action ${action}`)
    },
  }

  const budgetTool = {
    name: 'cairnline_budget',
    description: 'Show the Cairnline budget ledger status (limits, settled, reserved, remaining) for this session.',
    host: 'independent',
    parameters: { type: 'object', additionalProperties: false, properties: {} },
    output: {
      schema: { type: 'object', additionalProperties: false, properties: { account: { type: 'string' }, summary: { type: 'string' } }, required: ['account', 'summary'] },
      render: (_args, value) => [{ type: 'text', text: value.summary }],
    },
    async execute(_args, exec) {
      const sessionId = exec.agent?.session?.id
      const account = accountIdFor(sessionId)
      const status = ledger.status(account)
      const remaining = status.remaining
      const summary = [
        `account=${account} (session total: own + auxiliary)`,
        `mode=${config.budget.mode === 'enforce' ? 'enforce' : 'advisory'}${config.budget.mode === 'enforce' ? '' : ' (limits shown for information only; not enforced)'}`,
        `tokensIn settled/reserved/remaining: ${status.settled.tokensIn}/${status.reserved.tokensIn}/${remaining.tokensIn ?? 'unlimited'}`,
        `tokensOut settled/reserved/remaining: ${status.settled.tokensOut}/${status.reserved.tokensOut}/${remaining.tokensOut ?? 'unlimited'}`,
        `own tokensIn settled/reserved: ${status.ownSettled?.tokensIn ?? status.settled.tokensIn}/${status.ownReserved?.tokensIn ?? status.reserved.tokensIn}`,
        `toolCalls settled/remaining: ${status.settled.toolCalls}/${remaining.toolCalls ?? 'unlimited'}`,
        `costMicros settled/remaining (${ledger.prices.currency} micros): ${status.settled.costMicros}/${remaining.costMicros ?? 'unlimited'}`,
        `pressure=${(status.pressure * 100).toFixed(1)}% soft=${status.softExceeded} hard=${status.hardExceeded}`,
      ]
      if (sessionId) {
        const auxAccount = `${account}:aux`
        if (ledger.hasAccount(auxAccount)) {
          const aux = ledger.status(auxAccount)
          summary.push('', `auxiliaryAccount=${auxAccount}`, `auxiliary tokensIn settled/reserved/remaining: ${aux.settled.tokensIn}/${aux.reserved.tokensIn}/${aux.remaining.tokensIn ?? 'unlimited'}`, `auxiliary pressure=${(aux.pressure * 100).toFixed(1)}% soft=${aux.softExceeded} hard=${aux.hardExceeded}`)
        }
        const missionParent = ledger.accounts.get(account)?.parentId
        if (missionParent && missionParent.startsWith('mission:')) {
          const mission = ledger.status(missionParent)
          summary.push('', `missionAccount=${missionParent}`, `mission tokensIn settled/reserved/remaining: ${mission.settled.tokensIn}/${mission.reserved.tokensIn}/${mission.remaining.tokensIn ?? 'unlimited'}`, `mission costMicros (${ledger.prices.currency} micros): ${mission.settled.costMicros}/${mission.remaining.costMicros ?? 'unlimited'}`, `mission pressure=${(mission.pressure * 100).toFixed(1)}% soft=${mission.softExceeded} hard=${mission.hardExceeded}`)
        }
      }
      summary.push('', 'If a limit is exhausted, raise it explicitly with scripts/budget-admin.mjs, then reload/restart DSH.')
      return { account, summary: summary.join('\n') }
    },
  }

  const memoryTool = {
    name: 'cairnline_memory', description: 'Cairnline M4 memory seam: remember/recall/forget/consolidate/review/status. Secrets are rejected; global remembers require review.',
    host: 'independent',
    parameters: { type: 'object', additionalProperties: false, properties: { action: { type: 'string', enum: ['remember', 'recall', 'forget', 'consolidate', 'review', 'status'] }, scope: { type: 'string', enum: ['mission', 'project', 'global'] }, kind: { type: 'string', enum: ['episodic', 'semantic', 'procedural', 'preference'] }, content: { type: 'string' }, summary: { type: 'string' }, refs: { type: 'array', items: { type: 'string' } }, source: { type: 'string' }, topic: { type: 'string' }, importance: { type: 'number' }, query: { type: 'string' }, id: { type: 'string' }, approved: { type: 'boolean' }, maxItems: { type: 'number' }, reason: { type: 'string' } }, required: ['action'] },
    output: { schema: { type: 'object', additionalProperties: false, properties: { summary: { type: 'string' } }, required: ['summary'] }, render: (_a, v) => [{ type: 'text', text: v.summary }] },
    async execute(args = {}) { if (!memory) throw new Error('cairnline memory disabled'); const a = args.action; if (a === 'remember') { const r = await memory.remember({ scope: a.scope ?? args.scope ?? 'mission', kind: args.kind ?? 'semantic', content: args.content, summary: args.summary, refs: args.refs, source: args.source ?? 'tool', topic: args.topic, importance: args.importance, approved: args.approved }); return { summary: JSON.stringify({ id: r.record.id, status: r.record.status, duplicate: r.duplicate, conflictsWith: r.record.conflictsWith }) } } if (a === 'recall') { const r = await memory.recall(String(args.query ?? ''), { scope: args.scope ?? null, maxItems: Number.isFinite(args.maxItems) ? args.maxItems : undefined }); return { summary: JSON.stringify(r.map((x) => ({ id: x.id, scope: x.scope, content: x.content, source: x.source, refs: x.refs, score: x.score }))) } } if (a === 'forget') { const r = memory.forget({ id: args.id ?? null, scope: args.scope ?? null, reason: args.reason ?? 'tool' }); return { summary: JSON.stringify(r) } } if (a === 'consolidate') { const r = await memory.consolidate({ scope: args.scope ?? null }); return { summary: JSON.stringify(r) } } if (a === 'review') { const r = memory.review(String(args.id ?? ''), { approved: args.approved !== false }); return { summary: JSON.stringify(r ? { id: r.id, status: r.status } : { error: 'not found' }) } } if (a === 'status') return { summary: JSON.stringify(memory.status()) }; throw new Error(`cairnline_memory: unknown action ${a}`) },
  }
  const proposalsTool = {
    name: 'cairnline_proposals', description: 'Cairnline M4 failure -> proposal pipeline: record/list/get/review/status/materialize/changeset. Proposals are draft pending_review and never auto-applied; materialize writes accepted proposals as staged files only; changeset builds an isolated local git branch + patch + PR body (never pushes).',
    host: 'independent',
    parameters: { type: 'object', additionalProperties: false, properties: { action: { type: 'string', enum: ['record', 'list', 'get', 'review', 'status', 'materialize', 'changeset'] }, reason: { type: 'string' }, source: { type: 'string' }, evidence: { type: 'array', items: { type: 'string' } }, targetVersion: { type: 'string' }, category: { type: 'string' }, id: { type: 'string' }, decision: { type: 'string', enum: ['accept', 'reject'] }, reviewer: { type: 'string' }, note: { type: 'string' }, status: { type: 'string' }, outDir: { type: 'string' }, ids: { type: 'array', items: { type: 'string' } } }, required: ['action'] },
    output: { schema: { type: 'object', additionalProperties: false, properties: { summary: { type: 'string' } }, required: ['summary'] }, render: (_a, v) => [{ type: 'text', text: v.summary }] },
    execute(args = {}) { if (!proposals) throw new Error('cairnline proposals unavailable'); const a = args.action; if (a === 'record') { const r = proposals.recordFailure({ reason: args.reason ?? 'unspecified failure', source: args.source ?? 'tool', evidence: args.evidence ?? [], targetVersion: args.targetVersion ?? null, category: args.category }); return { summary: JSON.stringify({ failureId: r.failure.id, proposalId: r.proposal.id, category: r.proposal.category, kind: r.proposal.kind, status: r.proposal.status, applied: r.proposal.applied }) } } if (a === 'list') return { summary: JSON.stringify(proposals.list({ status: args.status ?? null })) }; if (a === 'get') return { summary: JSON.stringify(proposals.get(String(args.id ?? ''))) }; if (a === 'review') { const r = proposals.review(String(args.id ?? ''), { decision: args.decision, reviewer: args.reviewer ?? 'human', note: args.note ?? '' }); return { summary: JSON.stringify(r ? { id: r.id, status: r.status, applied: r.applied } : { error: 'not found' }) } }; if (a === 'changeset') { if (!args.outDir) throw new Error('cairnline_proposals: changeset requires outDir (isolated staging root, never inside a git work tree)'); const r = createProposalChangeset(proposals, { outDir: path.resolve(dataDir, String(args.outDir)), ...(Array.isArray(args.ids) && args.ids.length ? { ids: args.ids.map(String) } : {}) }); return { summary: JSON.stringify({ outDir: r.outDir, repoDir: r.repoDir, counts: r.counts, skipped: r.skipped, items: r.items.map((i) => ({ id: i.id, kind: i.kind, status: i.status, branch: i.branch, commit: i.commit, files: i.files, patchPath: i.patchPath, prBodyPath: i.prBodyPath, reason: i.reason, error: i.error })), applied: false, pushed: false, error: r.error }) } } if (a === 'materialize') { if (!args.outDir) throw new Error('cairnline_proposals: materialize requires outDir (relative paths resolve under the Cairnline dataDir)'); const m = materializeAccepted(proposals, { outDir: path.resolve(dataDir, String(args.outDir)) }); return { summary: JSON.stringify({ outDir: m.outDir, counts: m.counts, items: m.items, skipped: m.skipped, applied: false }) } } if (a === 'status') return { summary: JSON.stringify(proposals.status()) }; throw new Error(`cairnline_proposals: unknown action ${a}`) },
  }
  const compactTool = {
    name: 'cairnline_compact', description: 'Build the structured mission compaction digest (deterministic, token-budgeted: goal/state/completed/pending/facts/evidence/verbatim tail) for a mission.',
    host: 'independent', parameters: { type: 'object', additionalProperties: false, properties: { missionId: { type: 'string' }, maxTokens: { type: 'number' }, keepTail: { type: 'number' } }, required: ['missionId'] },
    output: { schema: { type: 'object', additionalProperties: false, properties: { summary: { type: 'string' } }, required: ['summary'] }, render: (_a, v) => [{ type: 'text', text: v.summary }] },
    async execute(args = {}) { const d = buildMissionCompaction(missionRuntime, String(args.missionId ?? ''), { maxTokens: Number.isFinite(args.maxTokens) ? args.maxTokens : 1200, keepTail: Number.isFinite(args.keepTail) ? args.keepTail : 4 }); return { summary: d.summary } },
  }
  const dashboardTool = {
    name: 'cairnline_dashboard', description: 'Return the current mission dashboard state as JSON (missions/tasks/attempts/evaluations/accounts/escalations) for the built-in local dashboard.',
    host: 'independent', parameters: { type: 'object', additionalProperties: false, properties: {} },
    output: { schema: { type: 'object', additionalProperties: false, properties: { summary: { type: 'string' } }, required: ['summary'] }, render: (_a, v) => [{ type: 'text', text: v.summary }] },
    async execute() { return { summary: JSON.stringify(buildDashboardState({ runtime: missionRuntime, ledger, coordinator: missionCoordinator, mergeQueue: null, proposals, memory })) } },
  }
  const isolationTool = {
    name: 'cairnline_isolation', description: 'Report the active Cairnline worker isolation policy and runtime verification status (container default: QEMU microVM, explicit blocked when missing/invalid).',
    host: 'independent', parameters: { type: 'object', additionalProperties: false, properties: {} },
    output: { schema: { type: 'object', additionalProperties: false, properties: { summary: { type: 'string' } }, required: ['summary'] }, render: (_a, v) => [{ type: 'text', text: v.summary }] },
    async execute() { return { summary: JSON.stringify(isolation ? { mode: isolation.mode, runtimeDir: isolation.runtimeDir, blocked: isolation.blocked, blockedReason: isolation.blockedReason, worktreeFallbackAllowed: isolation.worktreeFallbackAllowed, status: { available: isolation.status.available, code: isolation.status.code, runtime: isolation.status.runtime, version: isolation.status.version }, bundleOk: isolation.bundle?.ok ?? null } : { mode: 'disabled', blocked: true }) } },
  }
  const preset = config.preset ?? 'lean'
  const baseTools = [toolSearch, toolActivate, budgetTool, missionTool, workflowTool]
  const optionalTools = { memory: memoryTool, compact: compactTool, proposals: proposalsTool, dashboard: dashboardTool, isolation: isolationTool }
  const enabledOptional = TOOL_PRESET_OPTIONAL[preset] ?? TOOL_PRESET_OPTIONAL.lean
  for (const tool of [...baseTools, ...enabledOptional.map((name) => optionalTools[name])]) ctx.tools.register(tool)
}

/**
 * @param {any} ctx Cordis plugin context
 * @param {Record<string, unknown>} [rawConfig]
 */
export function apply(ctx, rawConfig = {}) {
  const config = normalizeConfig(rawConfig)
  const dataDir = config.dataDir || defaultDataDir()
  const instanceLock = config.mission?.instanceLock?.enabled === false ? null : acquireInstanceLock({ dataDir, staleMs: config.mission?.instanceLock?.staleMs, samePidTakeover: true })
  if (instanceLock && typeof ctx.effect === 'function') ctx.effect(() => () => { try { instanceLock.release() } catch { /* already released */ } })
  const isolation = createQemuIsolation({ dataDir, config: config.mission?.isolation ?? {} })
  try { ctx.cairnlineIsolation = isolation } catch { /* read-only ctx host: helper still exported */ }
  const localModel = config.mission?.localModel?.enabled === false ? null : createLocalModelRuntime({ dataDir, config: config.mission?.localModel ?? {} })
  try { ctx.cairnlineLocalModel = localModel } catch { /* read-only ctx host: helper still exported */ }
  let memoryEmbedder = null
  if (config.memory?.enabled !== false) {
    const emb = config.memory?.embedding ?? {}; const provider = emb.provider ?? 'neural-local'
    if (provider === 'hash') memoryEmbedder = new LocalHashEmbedding({ dimensions: emb.dimensions ?? 384 })
    else if (provider === 'external' && emb.external?.baseUrl && emb.external?.model) memoryEmbedder = new ExternalEmbeddingAdapter(emb.external)
    else memoryEmbedder = new NeuralLocalEmbedding({ runtimeDir: emb.runtimeDir || undefined, dimensions: emb.dimensions ?? 384 })
  }
  const memoryIndex = config.memory?.enabled === false ? null : new SqliteMemoryIndex({ dbPath: path.join(dataDir, 'memory', 'memory.sqlite') })
  if (memoryIndex && typeof ctx.effect === 'function') ctx.effect(() => () => { try { memoryIndex.close() } catch { /* already closed */ } })
  // ADR-0089: persistent SQLite vector index (Float32 BLOBs + cosine) so memory
  // recall survives restarts without re-embedding passages. Separate file from
  // the FTS index to avoid two writers on one SQLite database.
  const vectorIndex = config.memory?.enabled === false ? null : new SqliteVectorIndex({
    dbPath: path.join(dataDir, 'memory', 'vectors.sqlite'),
    modelKey: memoryEmbedder?.name ?? 'custom',
    dim: memoryEmbedder?.dimensions ?? null,
  })
  if (vectorIndex && typeof ctx.effect === 'function') ctx.effect(() => () => { try { vectorIndex.close() } catch { /* already closed */ } })
  const memory = config.memory?.enabled === false ? null : new MemoryService({ file: path.join(dataDir, 'memory', 'records.json'), auditFile: path.join(dataDir, 'memory', 'audit.jsonl'), embedder: memoryEmbedder, index: memoryIndex, vectorIndex })
  try { ctx.cairnlineMemory = memory } catch { /* read-only ctx host: helper still exported */ }
  const proposals = new ProposalPipeline({ file: path.join(dataDir, 'learning', 'proposals.json') })
  try { ctx.cairnlineProposals = proposals } catch { /* read-only ctx host: helper still exported */ }
  const ledgerLog = new JsonlLog(path.join(dataDir, 'ledger', 'events.jsonl'))
  const ledgerProjection = new SqliteProjection(path.join(dataDir, 'ledger', 'ledger.sqlite'), { log: ledgerLog })
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => () => { try { ledgerProjection.close() } catch { /* already closed */ } })
  }
  const ledger = new BudgetLedger({
    log: ledgerLog, projection: ledgerProjection,
    prices: config.budget.prices, priceMeta: config.budget.pricing, defaultLimits: config.budget.defaultLimit, softRatio: config.budget.softRatio,
  })
  const missionCoordinator = new MissionBudgetCoordinator({
    ledger, file: path.join(dataDir, 'missions.json'),
    roleBudgets: config.budget.roleBudgets?.enabled === true,
    executionShare: config.budget.roleBudgets?.executionShare,
    evaluationShare: config.budget.roleBudgets?.evaluationShare,
  })
  const missionRuntime = new MissionRuntime({
    file: path.join(dataDir, 'mission', 'events.jsonl'),
    budgetCoordinator: missionCoordinator,
  })
  const autoPilot = config.autoPilot?.mode === 'off' ? null : new AutoPilot({ dataDir, runtime: missionRuntime, config: config.autoPilot ?? {} })
  const autoPilotRunner = autoPilot ? new AutoPilotRunner({ runtime: missionRuntime, dataDir, repoDir: config.autoPilot?.repoDir || PLUGIN_ROOT, config: config.autoPilot ?? {}, proposalPipeline: proposals, subagentsProvider: () => { try { return ctx.subagents ?? (typeof ctx.get === 'function' ? ctx.get('subagents') : null) } catch { return null } } }) : null
  // ADR-0085: optional built-in human review dashboard (config.dashboard.autoStart,
  // default false). Wires proposals + memory so humans can review pending items;
  // starting it must never block or break plugin load.
  let dashboardHandle = null
  if (config.dashboard?.autoStart === true) {
    createDashboardServer({
      runtime: missionRuntime, ledger, coordinator: missionCoordinator, mergeQueue: null, proposals, memory,
      host: config.dashboard.host ?? '127.0.0.1', port: Number.isFinite(config.dashboard.port) ? config.dashboard.port : 4310,
    }).then((handle) => { dashboardHandle = handle }).catch(() => { /* dashboard auto-start is best-effort */ })
    if (typeof ctx.effect === 'function') ctx.effect(() => () => { try { dashboardHandle?.close?.() } catch { /* already closed */ } })
  }
  // ADR-0031: on host/plugin start, recover expired in-flight attempts left
  // behind by a previous process crash. Unexpired leases are untouched; a
  // recovery failure must never prevent the plugin from loading.
  const bootRegistry = globalThis.__cairnlineBootedDirs ?? (globalThis.__cairnlineBootedDirs = new Set())
  const bootKey = path.resolve(dataDir)
  const firstBootInProcess = !bootRegistry.has(bootKey)
  bootRegistry.add(bootKey)
  if (config.mission?.autoRecoverOnStart !== false && (firstBootInProcess || config.mission?.autoRecoverOnHotReload === true)) {
    try { missionRuntime.recoverOrphans({ now: Date.now() }) } catch { /* startup recovery is best-effort */ }
  }
  // ADR-0047: opt-in background supervisor tick (default off; host owns lifecycle).
  if (config.mission?.supervisor?.autoStart === true) {
    const lockFile = config.mission.supervisor.lockFile ?? path.join(dataDir, 'mission', 'supervisor.lock')
    const supervisor = new MissionSupervisor({ runtime: missionRuntime, lockFile })
    const intervalMs = Number.isFinite(config.mission.supervisor.intervalMs) ? config.mission.supervisor.intervalMs : 30000
    if (supervisor.start({ intervalMs, lockFile })) {
      ctx.effect(() => () => { try { supervisor.stop() } catch { /* already stopped */ } })
    }
  }
  const estimator = new TokenEstimator()
  const calibrator = new UsageCalibrator()
  const calibration = new AdaptiveCalibration({
    file: path.join(dataDir, 'token-calibration.json'),
    window: config.budget.calibration?.window,
    minSamples: config.budget.calibration?.minSamples,
    clampMin: config.budget.calibration?.clampMin,
    clampMax: config.budget.calibration?.clampMax,
    defaults: config.budget.calibration?.defaults,
  })
  const calibrationEnabled = config.budget.calibration?.enabled !== false
  const grants = new GrantStore({
    log: new JsonlLog(path.join(dataDir, 'grants', 'events.jsonl')),
    ttlMs: config.policy.grantTtlMs, usesLeft: config.policy.grantUses,
  })
  const policy = new PolicyEngine({
    rules: config.policy.rules, grants,
    ssrf: {
      enabled: config.policy.ssrfGuard,
      shellGuard: config.policy.ssrfShellGuard !== false,
      resolveDns: config.policy.ssrfResolveDns,
      failClosed: config.policy.ssrfFailClosed,
      lookup: (hostname) => dnsLookup(hostname, { all: true, verbatim: true }),
    },
    sensitiveFiles: {
      enabled: config.policy.sensitiveFilesGuard !== false,
      mode: config.policy.sensitiveFilesMode === 'deny' ? 'deny' : 'ask',
      allow: Array.isArray(config.policy.sensitiveFilesAllow) ? config.policy.sensitiveFilesAllow : [],
      extraPaths: Array.isArray(config.policy.sensitiveFilesExtraPaths) ? config.policy.sensitiveFilesExtraPaths : [],
    },
    auditLog: new JsonlLog(path.join(dataDir, 'policy', 'events.jsonl')),
  })

  const exposure = new DshToolExposure({
    ctx, coreTools: config.context.coreTools, searchLimit: config.context.searchLimit,
    enabled: config.context.progressiveTools,
    extraDenyForAgent: (agent) => deniedToolsForAgent({ agent, config, coordinator: missionCoordinator }),
  })
  // When a session is bound to a mission role at runtime, re-apply tool
  // restrictions so evaluation sessions immediately receive the deny set.
  missionCoordinator.onChange = () => { try { exposure.refreshAll() } catch { /* exposure refresh is best-effort */ } }
  // Register Cairnline's own tools first so they can be part of the initial
  // allowed set when an agent attaches (restrict() validates inherited names).
  toolDefinitions(ctx, { ledger, exposure, config, missionCoordinator, missionRuntime, memory, proposals, isolation, autoPilotRunner, autoPilot, dataDir })
  // L1 Auto-Pilot: detect long prompts, auto-create a durable mission plan and
  // inject one model-facing notice. Assist mode waits for one explicit confirm;
  // auto mode arms/starts immediately. Detection itself is local and free.
  if (autoPilot) {
    ctx.on('agent/pre-step', async (payload, next) => {
      const decision = await next()
      try {
        if (decision && decision.kind !== 'reject' && payload?.agent && typeof payload.agent.inject === 'function') {
          const sessionId = String(payload.agent.session?.id ?? payload.agent.id ?? 'unknown')
          const result = autoPilot.observe(decision.messages ?? payload.messages ?? [], { sessionId })
          if (result.notice) await Promise.resolve(payload.agent.inject(buildAutoPilotInjection(result.notice))).catch(() => {})
          // L2: once armed/started (assist-confirmed or auto mode), drive the
          // mission asynchronously through DSH subagent workers/evaluators.
          if ((result.action === 'started' || result.action === 'auto-started') && autoPilotRunner) {
            autoPilotRunner.run(result.missionId, { parent: payload.agent }).catch(() => {})
          }
        }
      } catch { /* auto-pilot must never block the step */ }
      return decision
    })
  }
  // ADR-0022: automatic tool→EffectLedger interception for sessions bound to
  // an active mission attempt. Pass-through when no active attempt matches.
  ctx.on('tools/execute', createToolEffectInterceptor({ runtime: missionRuntime }))
  if (config.context.progressiveTools) {
    exposure.install()
  }

  // M2 gate G1: compact newly published skill catalogs on their way into the
  // step. Prepend so this listener wraps the built-in tool-skill listener and
  // sees the final decision (same pattern as reminder plugins).
  if (config.context.compactSkillCatalog) {
    ctx.on('agent/pre-step', async (_payload, next) => {
      if (instanceLock) instanceLock.heartbeat()
      const decision = await next()
      if (!decision || decision.kind === 'reject' || !Array.isArray(decision.messages)) return decision
      const messages = compactSkillCatalogMessages(decision.messages, {
        maxDescriptionLength: config.context.skillCatalogMaxDescriptionLength,
      })
      return messages === decision.messages ? decision : { ...decision, messages }
    }, { prepend: true })
  }

  const pendingAsks = new Map()
  const askedById = new Map()

  // 1) Budget reservation/settlement around every routed LLM stream.
  if (config.budget.enabled) {
    ctx.on('llm/stream', (options, next) => {
      let route = `${options.provider}/${options.model}`
      const sessionId = options.sessionId ? String(options.sessionId) : undefined
      const purpose = options.purpose ?? 'conversation'
      const directMissionId = options.missionId ? String(options.missionId) : null
      const missionId = directMissionId ?? (sessionId ? missionCoordinator.missionIdForSession(sessionId) : null)
      const baseAccountId = accountIdFor(sessionId)
      const accountId = accountForCall(sessionId, purpose, config)
      // The session account is always the parent/total envelope. Auxiliary
      // spend lives in a child account with its own sub-limit and rolls up
      // into this total through BudgetLedger's subtree accounting (ADR-0009).
      // G4b: a mission-scoped call opens `session:<id>` under the mission total
      // `mission:<id>:total`; the session's `:aux` child then rolls up through
      // the session into the mission envelope automatically.
      if (missionId && sessionId) {
        const missionIdAccount = missionAccountId(missionId)
        if (!ledger.hasAccount(missionIdAccount)) ledger.openAccount(missionIdAccount, { kind: 'mission', limits: {} })
        if (!ledger.hasAccount(baseAccountId)) {
          ledger.openAccount(baseAccountId, { kind: 'session', limits: config.budget.defaultLimit, parentId: missionIdAccount })
        } else {
          const currentParent = ledger.accounts.get(baseAccountId).parentId ?? null
          // Sessions already parented under a mission role child (e.g.
          // mission:<id>:evaluation / :execution) must keep that role parent.
          const alreadyUnderMission = currentParent === missionIdAccount
            || (typeof currentParent === 'string' && currentParent.startsWith(`mission:${missionId}:`))
          if (!alreadyUnderMission) {
            const moved = ledger.reparentAccount(baseAccountId, missionIdAccount, {
              reason: directMissionId ? 'missionId on llm/stream' : 'mission binding', actor: 'mission-runtime',
            })
            if (!moved.ok) throw new Error(`Cairnline mission attach failed: ${moved.code}`)
          }
        }
      } else if (!ledger.hasAccount(baseAccountId)) {
        ledger.openAccount(baseAccountId, { kind: sessionId ? 'session' : 'shared', limits: config.budget.defaultLimit })
      }
      if (accountId !== baseAccountId && !ledger.hasAccount(accountId)) {
        ledger.openAccount(accountId, { kind: 'auxiliary', limits: config.budget.auxiliaryLimit, parentId: baseAccountId })
      }
      // Product-path tiered model routing: apply before reservation/route
      // estimation so budget and settlement use the actual provider/model.
      const routing = config.modelRouting
      if (routing?.enabled && routing.tiers && (!routing.provider || options.provider === routing.provider)) {
        const accountStatus = ledger.status(accountId)
        const chosen = selectDshModelTier({ tiers: routing.tiers, requestedTier: routing.defaultTier ?? 'standard', allowDegradation: routing.allowDegradation !== false, budgetPressure: accountStatus?.pressure ?? 0, threshold: routing.budgetPressureThreshold ?? 0.85 })
        if (chosen && (chosen.provider !== options.provider || chosen.model !== options.model)) {
          options.provider = chosen.provider; options.model = chosen.model; route = `${options.provider}/${options.model}`
        }
      }
      const estimate = estimator.estimateRequest(options)
      const promptTokens = calibrationEnabled ? calibration.adjust(route, purpose, estimate.promptTokens) : estimate.promptTokens
      const maxOut = Number.isFinite(options.maxTokens) ? options.maxTokens : config.budget.defaultMaxOutputTokens
      const reservation = ledger.reserve(accountId, {
        tokensIn: promptTokens,
        tokensOut: maxOut,
      }, { meta: { route, purpose }, enforce: config.budget.mode === 'enforce' })
      if (!reservation.ok) {
        try {
          const scope = String(reservation.scopeAccountId ?? '')
          let missionId = sessionId ? missionCoordinator.missionIdForSession(sessionId) : null
          let role = sessionId ? missionCoordinator.roleForSession(sessionId) : null
          const roleMatch = scope.match(/^mission:(.+):(execution|evaluation)$/)
          if (roleMatch) { missionId = roleMatch[1]; role = roleMatch[2] }
          else if (!missionId && scope.startsWith('mission:')) {
            const totalMatch = scope.match(/^mission:(.+):total$/)
            if (totalMatch) missionId = totalMatch[1]
            role = scope.endsWith(':evaluation') ? 'evaluation' : 'execution'
          }
          if (missionId) {
            const reason = role === 'evaluation' ? 'evaluator-budget-exhausted' : 'budget-exhausted'
            missionRuntime.blockMissionForBudget(missionId, {
              reason,
              details: { bucket: reservation.bucket ?? null, scopeAccountId: scope, accountId, sessionId: sessionId ?? null, purpose: String(purpose) },
            })
          }
        } catch { /* mission blocking must not mask the original budget denial */ }
        const error = new Error(`[cairnline] ${reservation.reason} (${purpose} account ${accountId}; raise the limit with scripts/budget-admin.mjs, then reload or restart DSH)`)
        error.code = 'CAIRNLINE_BUDGET_EXHAUSTED'
        throw error
      }
      const iterable = next()
      return (async function* stream() {
        let usage
        try {
          for await (const chunk of iterable) {
            if (chunk?.type === 'usage') usage = chunk.usage
            yield chunk
          }
        } finally {
          if (usage) {
            const buckets = ledger.usageBuckets(route, usage)
            ledger.settle(reservation.reservationId, buckets, { estimated: false })
            const actualPrompt = (usage.inputTokens ?? 0) + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0)
            if (actualPrompt > 0) {
              calibrator.record({ route, estimatedPrompt: estimate.promptTokens, actualPrompt })
              if (calibrationEnabled) calibration.observe(route, purpose, estimate.promptTokens, actualPrompt)
            }
          } else {
            // Provider gave no usage: settle at the reserved envelope (conservative), never silently free.
            ledger.settle(reservation.reservationId, reservation.buckets, { estimated: true })
          }
        }
      })()
    })
  }

  // 2) Count every tool call against the ledger after it settles.
  if (config.budget.enabled) {
    ctx.on('tools/result', (exec) => {
      const accountId = accountIdFor(exec.agent?.session?.id ? String(exec.agent.session.id) : undefined)
      ledger.charge(accountId, { toolCalls: 1 }, { meta: { tool: exec.name } })
    })
  }

  // 3) Policy pre-execute gate. Budget is enforced only where money is spent
  // (llm/stream). Denying tools here locked the agent out of reading the ledger
  // or repairing its own workspace after a cap was hit, so it is intentionally absent.
  ctx.on('tools/pre-execute', async (exec, next) => {
    const sessionId = exec.agent?.session?.id ? String(exec.agent.session.id) : null
    if (!config.policy.enabled) return next()
    const decision = await policy.evaluate({ tool: exec.name, args: exec.arguments, sessionId, callId: String(exec.callId) })
    if (decision.decision === 'deny') {
      return {
        kind: 'deny', reason: decision.reason,
        info: { name: 'CairnlinePolicyDenied', code: 'CAIRNLINE_POLICY_DENIED', reason: decision.ruleId ?? 'policy' },
      }
    }
    if (decision.decision === 'ask') {
      pendingAsks.set(String(exec.callId), {
        callId: String(exec.callId), tool: exec.name, argsDigest: decision.argsDigest, sessionId, ruleId: decision.ruleId, reason: decision.reason,
      })
      return { kind: 'ask', reason: decision.reason, displayReason: { en: decision.reason, zh: `Cairnline 策略请求批准：${decision.reason}` } }
    }
    return next()
  })

  // 4) Remember successful one-shot approvals as scoped, revocable grants.
  ctx.on('session/event', (session, event) => {
    if (!event || !config.policy.rememberApprovals) return
    if (event.type === 'approval/asked') {
      const callId = event.data?.callId === undefined ? null : String(event.data.callId)
      const pending = callId === null ? null : pendingAsks.get(callId)
      if (pending) askedById.set(String(event.data.id), { ...pending, approvalId: String(event.data.id) })
    } else if (event.type === 'approval/decided') {
      const approvalId = String(event.data?.id)
      const pending = askedById.get(approvalId)
      if (!pending) return
      askedById.delete(approvalId)
      pendingAsks.delete(String(pending.callId))
      if (event.data.outcome === 'allowed-once') {
        grants.add({
          tool: pending.tool, argsDigest: pending.argsDigest,
          sessionId: String(session.id ?? pending.sessionId), ttlMs: config.policy.grantTtlMs,
          usesLeft: config.policy.grantUses, issuedBy: 'approval', reason: `remembered approval for ${pending.tool} (${pending.ruleId})`,
        })
      }
    }
  })
}

export default { name, inject, apply }
