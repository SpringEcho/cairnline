// SPDX-License-Identifier: MIT
// M1 configuration defaults and normalization. No external schema dependency:
// keep the plugin loadable in any DSH install layout.

import { mergeDeep } from './core/util.js'

export const DEFAULT_CORE_TOOLS = [
  'read', 'write', 'edit', 'apply_patch', 'glob', 'grep', 'bash', 'pwsh',
  'present', 'ask_user_question', 'skill', 'todo_write', 'web_search', 'web_fetch',
  'send_message', 'list_agents', 'subagent', 'subagent_fork', 'wait_agent',
  'create_goal', 'get_goal', 'update_goal',
  'cairnline_tool_search', 'cairnline_tool_activate', 'cairnline_budget',
]

export const DEFAULT_BUDGET_LIMITS = {
  tokensIn: 5_000_000,
  tokensOut: 1_000_000,
  costMicros: 50_000_000,
  toolCalls: 5_000,
  wallMs: 24 * 60 * 60 * 1000,
}

export function defaultConfig() {
  return {
    dataDir: '',
    budget: {
      enabled: true,
      defaultLimit: { ...DEFAULT_BUDGET_LIMITS },
      softRatio: 0.8,
      defaultMaxOutputTokens: 8192,
      prices: {},
    },
    policy: {
      enabled: true,
      ssrfGuard: true,
      ssrfResolveDns: true,
      ssrfFailClosed: false,
      rememberApprovals: true,
      grantTtlMs: 8 * 60 * 60 * 1000,
      grantUses: 5,
      rules: [],
    },
    context: {
      progressiveTools: true,
      coreTools: [...DEFAULT_CORE_TOOLS],
      searchLimit: 8,
    },
  }
}

/**
 * Merge user config over defaults. Arrays are replaced, not concatenated.
 * @param {Record<string, unknown>|undefined} raw
 */
export function normalizeConfig(raw) {
  const merged = mergeDeep(defaultConfig(), raw ?? {})
  // mergeDeep keeps defaults for arrays only when the user omits them; explicit arrays replace by assignment.
  return merged
}
