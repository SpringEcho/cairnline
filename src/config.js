// SPDX-License-Identifier: MIT
// M1 configuration defaults and normalization. No external schema dependency:
// keep the plugin loadable in any DSH install layout.

import { mergeDeep } from './core/util.js'

export const DEFAULT_CORE_TOOLS = [
  'read', 'write', 'edit', 'apply_patch', 'glob', 'grep', 'bash', 'pwsh',
  'present', 'ask_user_question', 'skill', 'todo_write', 'web_search', 'web_fetch',
  // CUA program entry: keep it resident in profiles where it is available.
  'cua_run_code',
  'send_message', 'list_agents', 'subagent', 'subagent_fork', 'wait_agent',
  'create_goal', 'get_goal', 'update_goal',
  'cairnline_tool_search', 'cairnline_tool_activate', 'cairnline_budget', 'cairnline_mission', 'cairnline_workflow', 'cairnline_memory', 'cairnline_proposals', 'cairnline_compact', 'cairnline_dashboard', 'cairnline_isolation',
]

export const DEFAULT_BUDGET_LIMITS = {
  // M1.1: the original 5M input cap was only ~8 steps on a 470k-token session.
  // Input tokens are re-sent on every model call, so long agent sessions are
  // inherently expensive; 100M leaves room for a full working day of steps.
  tokensIn: 100_000_000,
  tokensOut: 2_000_000,
  costMicros: 50_000_000,
  toolCalls: 5_000,
  wallMs: 24 * 60 * 60 * 1000,
}

// Community-facing tool surface presets (ADR-0083). `lean` is the default:
// core Cairnline tools plus memory. Memory stays resident (not merely
// searchable) so default sessions can still discover and call it; the heavier
// optional tools are opt-in. Explicit `balanced` keeps its historical meaning.
export const TOOL_PRESET_OPTIONAL = {
  minimal: [],
  lean: ['memory'],
  balanced: ['memory', 'compact'],
  full: ['memory', 'compact', 'proposals', 'dashboard', 'isolation'],
}

export const PRESET_NAMES = Object.keys(TOOL_PRESET_OPTIONAL)

/**
 * DeepSeek official API pricing in CNY per million tokens, effective
 * 2026-12-20 (G4a). Source: https://api-docs.deepseek.com/zh-cn/quick_start/pricing
 * Peak = Beijing Mon-Fri 09:00-12:00 / 14:00-18:00, excluding Chinese public
 * holidays; all other times (incl. weekends) are off-peak at half price.
 * The official holiday calendar is configurable via `budget.pricing.holidays`.
 */
export function officialPriceRoutes() {
  return {
    'deepseek-official/deepseek-flash': {
      currency: 'CNY',
      peak: { inputPerMTok: 2, outputPerMTok: 8, cacheReadPerMTok: 0.04, cacheWritePerMTok: 2 },
      offPeak: { inputPerMTok: 1, outputPerMTok: 4, cacheReadPerMTok: 0.02, cacheWritePerMTok: 1 },
    },
    'deepseek-official/deepseek-v4-pro': {
      currency: 'CNY',
      peak: { inputPerMTok: 9.0, outputPerMTok: 27.0, cacheReadPerMTok: 0.30, cacheWritePerMTok: 9.0 },
      offPeak: { inputPerMTok: 4.5, outputPerMTok: 13.5, cacheReadPerMTok: 0.15, cacheWritePerMTok: 4.5 },
    },
  }
}

export function officialPricingMeta() {
  return {
    currency: 'CNY',
    effectiveFrom: '2026-12-20',
    source: 'https://api-docs.deepseek.com/zh-cn/quick_start/pricing',
    timezone: 'Asia/Shanghai',
    holidays: [],
  }
}

export function defaultConfig() {
  return {
    dataDir: '',
    // Community-facing tool surface presets (ADR-0083):
    // minimal = core Cairnline tools only; lean (default) = minimal + memory;
    // balanced = lean + compact; full = all M4 tools (memory, proposals,
    // compact, dashboard, isolation).
    preset: 'lean',
    // L1 Auto-Pilot: assist auto-creates a mission plan for long prompts and
    // waits for one confirmation; auto arms/starts it immediately; off disables.
    autoPilot: {
      mode: 'assist',
      maxAttempts: 3,
      maxTokensIn: 200000,
      maxTokensOut: 40000,
      maxCostMicros: 5000000,
      concurrency: 2,
      maxSteps: 30,
      provider: 'spawn',
      worktree: true,
      targetBranch: 'cairnline/autopilot',
      repoDir: '',
    },
    budget: {
      enabled: true,
      // 'advisory' (default): ledger records and settles every call, but limits
      // never block the model stream. 'enforce': hard caps are opt-in.
      mode: 'advisory',
      defaultLimit: { ...DEFAULT_BUDGET_LIMITS },
      softRatio: 0.8,
      // Auxiliary model calls (auto-review, session-title, ...) get their own
      // child account so they are bounded separately while still counting
      // against the session's total cap. '*' routes every non-conversation
      // purpose to `<session>:aux`.
      auxiliaryPurposes: ['*'],
      // Default auxiliary sub-limit as a fraction of defaultLimit. The parent
      // session account still enforces the combined total (ADR-0009).
      auxiliaryShare: 0.2,
      auxiliaryLimit: null,
      // Opt-in ADR-0005 role sub-accounts: when enabled and a mission has
      // explicit limits, execution/evaluation child accounts get split limits
      // and execution/evaluation sessions bind under their role child.
      roleBudgets: { enabled: false, executionShare: 0.85, evaluationShare: 0.15 },
      // Usage-validated calibration of the CJK-aware prompt estimate, keyed by
      // purpose+route. Starts at factor 1 until minSamples observations exist.
      calibration: {
        enabled: true,
        window: 40,
        minSamples: 3,
        clampMin: 0.5,
        clampMax: 2.0,
        defaults: {},
      },
      defaultMaxOutputTokens: 8192,
      prices: officialPriceRoutes(),
      pricing: officialPricingMeta(),
    },
    // Product-path tiered model routing on the DSH llm/stream hook. It only
    // rewrites provider/model when options.provider matches `provider` and a
    // configured tier is available; pressure comes from the live budget ledger.
    modelRouting: {
      enabled: false,
      provider: '',
      defaultTier: 'standard',
      allowDegradation: true,
      budgetPressureThreshold: 0.85,
      tiers: {},
    },
    // Opt-in workflow-tool authorization (ADR-0026). Disabled by default to
    // preserve existing single-operator setups.
    mission: {
      autoRecoverOnStart: true,
      autoRecoverOnHotReload: false,
      instanceLock: { enabled: true, staleMs: 120000 },
      // M3 exit: container isolation is the default policy for untrusted workers.
      // Worktree/snapshot is only an explicit fallback; missing runtime is blocked,
      // never silently downgraded. runtimeDir defaults to <dataDir>/runtime/qemu-container.
      isolation: { mode: 'container', runtime: 'qemu', runtimeDir: '', memoryMb: 256, timeoutMs: 90000, allowWorktreeFallback: false },
      localModel: { enabled: true, runtimeDir: '', timeoutMs: 30000, maxTokens: 24, temp: 0, seed: 1 },
      supervisor: { autoStart: false, intervalMs: 30000 },
      authorization: {
        enabled: false, operatorSessions: [], allowedRoles: {},
        // ADR-0027: evaluation-bound sessions get these tools denied by the
        // progressive-disclosure restriction (read-only default, configurable).
        evaluationDeniedTools: ['write', 'edit', 'apply_patch', 'pwsh', 'bash', 'cua_run_code', 'cairnline_mission'],
      },
    },
    policy: {
      enabled: true,
      ssrfGuard: true,
      ssrfShellGuard: true,
      sensitiveFilesGuard: true,
      sensitiveFilesMode: 'ask',
      sensitiveFilesAllow: [],
      ssrfResolveDns: true,
      ssrfFailClosed: false,
      rememberApprovals: true,
      grantTtlMs: 8 * 60 * 60 * 1000,
      grantUses: 5,
      rules: [],
    },
    // M4 memory service defaults: local hash n-gram vectors + JSON durable store.
    memory: { enabled: true, provider: 'local', nearDuplicateThreshold: 0.95, embedding: { provider: 'neural-local', runtimeDir: '', dimensions: 384 } },
    dashboard: { autoStart: false, host: '127.0.0.1', port: 4310 },
    context: {
      progressiveTools: true,
      coreTools: [...DEFAULT_CORE_TOOLS],
      searchLimit: 8,
      // M2 gate G1: shorten the model-visible skill catalog text while keeping
      // the built-in skill tool and on-demand body loading unchanged.
      compactSkillCatalog: true,
      skillCatalogMaxDescriptionLength: 96,
    },
  }
}

/**
 * Merge user config over defaults. Arrays are replaced, not concatenated.
 * @param {Record<string, unknown>|undefined} raw
 */
export function normalizeConfig(raw) {
  const merged = mergeDeep(defaultConfig(), raw ?? {})
  merged.preset = PRESET_NAMES.includes(merged.preset) ? merged.preset : 'lean'
  merged.budget.mode = merged.budget.mode === 'enforce' ? 'enforce' : 'advisory'
  // Auxiliary child account: 20% of the session envelope by default; explicit
  // per-bucket overrides merge over that derived sub-limit. The parent session
  // account remains the combined total caps for own + auxiliary spend.
  const shareRaw = Number(merged.budget.auxiliaryShare)
  const share = Number.isFinite(shareRaw) ? Math.min(1, Math.max(0, shareRaw)) : 0.2
  const derived = {}
  for (const [bucket, value] of Object.entries(merged.budget.defaultLimit ?? {})) {
    if (typeof value !== 'number' || !Number.isFinite(value)) continue
    derived[bucket] = bucket === 'wallMs' ? value : Math.floor(value * share)
  }
  const explicit = merged.budget.auxiliaryLimit && typeof merged.budget.auxiliaryLimit === 'object'
    ? merged.budget.auxiliaryLimit : {}
  merged.budget.auxiliaryLimit = { ...derived, ...explicit }
  // mergeDeep keeps defaults for arrays only when the user omits them; explicit arrays replace by assignment.
  return merged
}
