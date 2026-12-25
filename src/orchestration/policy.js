// SPDX-License-Identifier: MIT
// ADR-0093: adaptive orchestration policy.
//
// A harness only earns its overhead when the task is hard enough, verifiable
// enough or long enough for orchestration to pay off. This module is the
// deterministic routing layer: it decides between
//   - single-pass: answer directly, no mission/orchestrator tax
//   - mission:     durable plan/retry/recovery with an independent evaluator
//   - best-of-n:   sample several isolated candidates and let a verifier pick
// It never calls a model and never executes tools; it only routes.

const STRONG = ['长任务', '无人值守', '从头到尾', '持续做完', '全部做完', '全部完成', '完整实现', '端到端', '多阶段', '直到完成', '一口气', 'long task', 'unattended', 'end-to-end', 'until done', 'multi-stage']
const GENERAL = ['实现', '开发', '修复', '重构', '迁移', '升级', '优化', '设计', '集成', '并行', '批量', '文档', '测试', '验收', '阶段', 'benchmark', 'refactor', 'implement', 'migrate', 'upgrade', 'integrate', 'parallel', 'multi-file', 'verify']

const MULTI_FILE_RE = /(?:\bmulti[- ]?file\b|\bmultiple files\b|\bparallel\b|\brefactor(?:ing)?\b|\bmigrat(?:e|ion|ing)\b|\bbatch\b|\bend[- ]to[- ]end\b|\bacross\s+\d+\s+files?\b|\b(?:in|across)\s+\d+\s+files?\b|多文件|重构|迁移|批量|并行|端到端|全仓库|多模块)/i
const VERIFY_RE = /(?:\bunit tests?\b|\btests?\b|\btest suite\b|\bverify\b|\bverification\b|\bacceptance\b|\bassert(?:ion)?s?\b|\blint\b|\btypecheck\b|\bchecks?\b|测试|验收|校验|验证|断言)/i
const MEMORY_RE = /(?:\bremember\b|\brecall\b|\bprevious session\b|\bcross[- ]session\b|\bmemory\b|\blast time\b|\bearlier (?:decision|agreement|conclusion)\b|记住|回忆|上次|之前的?(?:决定|约定|结论)|跨会话|记忆)/i
const RISK_RE = /(?:\bsecurity\b|\bauth(?:entication|orization)?\b|\bcredentials?\b|\bsecrets?\b|\bproduction\b|\bdelete\b|\bdrop table\b|安全|鉴权|认证|凭据|密钥|生产环境|删除数据)/i
const EXPLICIT_RE = /(?:\bbest[- ]of[- ]n\b|\bmission\b|\bworkflow\b|\borchestrat(?:e|ion)\b|编排|任务板|工作流|多智能体)/i
const MODES = new Set(['single-pass', 'mission', 'best-of-n'])

/**
 * Deterministic long-task detector kept for backwards compatibility (AutoPilot
 * previously owned this function; it now lives here and is re-exported).
 */
export function detectLongTask(text) {
  const value = String(text ?? '').trim(); if (value.length < 24) return { detected: false, score: 0, signals: [] }
  const lower = value.toLowerCase(); const signals = []
  let score = 0
  for (const k of STRONG) if (lower.includes(k.toLowerCase())) { score += 3; signals.push(k) }
  for (const k of GENERAL) if (lower.includes(k.toLowerCase())) { score += 1; if (!signals.includes(k)) signals.push(k) }
  if (value.length >= 120) score += 2
  if (value.length >= 300) score += 2
  if (/[\n\r].*[\n\r]/.test(value)) score += 1
  const detected = score >= 4 && signals.length >= 2
  return { detected, score, signals: signals.slice(0, 8) }
}

const clampCandidates = (n) => Math.max(2, Math.min(5, Number.isFinite(n) ? Math.trunc(n) : 3))

/**
 * Decide how a task should be orchestrated.
 * @param {{prompt?: string, text?: string, goal?: string, task?: any, files?: string[], detection?: {detected:boolean,score:number,signals:string[]}, verifiable?: boolean, needsMemory?: boolean, longContext?: boolean, highRisk?: boolean, contextTokens?: number, failedAttempts?: number, explicit?: 'single-pass'|'mission'|'best-of-n'|null, candidates?: number, escalateOnFailure?: boolean, budget?: {allowOrchestration?: boolean, remainingCostMicros?: number, maxCandidates?: number}}} [input]
 */
export function decideOrchestration(input = {}) {
  const prompt = String(input.prompt ?? input.text ?? input.goal ?? '')
  const detection = input.detection ?? detectLongTask(prompt)
  const task = input.task && typeof input.task === 'object' ? input.task : {}
  const files = Array.isArray(input.files) ? input.files : []
  const failedAttempts = Number.isFinite(input.failedAttempts) ? input.failedAttempts : Number(task.attemptCount ?? 0)
  const multiFile = files.length >= 3 || MULTI_FILE_RE.test(prompt) || detection.score >= 3
  const verifiable = input.verifiable === true || VERIFY_RE.test(prompt)
  const needsMemory = input.needsMemory === true || MEMORY_RE.test(prompt)
  const longContext = input.longContext === true || prompt.length >= 1200 || (Number.isFinite(input.contextTokens) && input.contextTokens >= 60000)
  const highRisk = input.highRisk === true || RISK_RE.test(prompt)
  const explicitRequest = EXPLICIT_RE.test(prompt)
  const signals = { detected: detection.detected === true, detectionScore: detection.score ?? 0, detectionSignals: detection.signals ?? [], promptChars: prompt.length, fileCount: files.length, multiFile, verifiable, needsMemory, longContext, highRisk, explicitRequest, failedAttempts }
  const reasons = []
  if (detection.detected) reasons.push('long-task:' + (detection.signals ?? []).slice(0, 4).join('+'))
  if (multiFile) reasons.push(files.length >= 3 ? `multi-file:${files.length} files` : 'multi-file-or-parallel-prompt')
  if (verifiable) reasons.push('has-verification-signal')
  if (needsMemory) reasons.push('memory-signal')
  if (longContext) reasons.push('long-context')
  if (highRisk) reasons.push('high-risk')
  if (failedAttempts > 0) reasons.push(`retrying:previous-attempts=${failedAttempts}`)
  if (explicitRequest) reasons.push('explicit-orchestration-request')

  const result = (mode, extra = {}) => ({ mode, candidates: 1, needsMemory, verifiable, signals, reasons, ...extra })

  if (input.explicit && MODES.has(input.explicit)) return result(input.explicit, { candidates: input.explicit === 'best-of-n' ? clampCandidates(input.candidates) : 1, reasons: ['explicit:' + input.explicit, ...reasons] })

  const budget = input.budget ?? null
  const budgetBlocked = Boolean(budget && (budget.allowOrchestration === false || (Number.isFinite(budget.remainingCostMicros) && budget.remainingCostMicros <= 0)))
  if (budgetBlocked) return result('single-pass', { downgraded: true, budgetBlocked: true, reasons: ['budget-blocked-orchestration', ...reasons] })

  // A verifier proven a prior attempt wrong: stop gambling on one sample and
  // escalate into a durable mission whose evaluator drives the next attempt.
  if (failedAttempts > 0 && (verifiable || multiFile || longContext || detection.detected || input.escalateOnFailure === true)) {
    return result('mission', { retrying: true, reasons: ['verifier-guided-retry', ...reasons] })
  }

  // Best-of-N only when the outcome is checkable: extra samples without a
  // trustworthy selector just multiply cost.
  if (verifiable && (multiFile || detection.detected || prompt.length >= 300 || Number.isFinite(input.candidates))) {
    const requested = input.candidates ?? budget?.maxCandidates ?? 3
    const candidates = budget?.maxCandidates != null ? Math.min(clampCandidates(requested), clampCandidates(budget.maxCandidates)) : clampCandidates(requested)
    return result('best-of-n', { candidates, reasons: ['verifiable-and-complex', ...reasons] })
  }

  if (detection.detected || (multiFile && (verifiable || prompt.length >= 160 || detection.score >= 2)) || longContext || explicitRequest) {
    return result('mission', reasons)
  }

  // Everything else stays single-pass: no mission/tool/schema tax. Memory-only
  // quirks (recall a fact from a previous session) are still flagged so a
  // single-pass caller can enable the memory seam without a full mission.
  return result('single-pass', { reasons: ['below-orchestration-threshold', ...reasons] })
}
