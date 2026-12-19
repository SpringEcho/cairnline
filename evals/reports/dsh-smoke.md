# DSH smoke verification — 2026-12-19

Environment: Windows, Node v26.15.0, `@deepseek-ai/dsh` 0.3.0-rc.2, isolated `DSH_HOME` (never the user's live profile), headless profile, loopback mock LLM (`@deepseek-ai/dsh-llm-mock-server`, sequence `success`). Task: "Reply with hello."

## What was checked

1. `dsh plugin --profile smoke add <local checkout>` installed `@cairnline/bundle` as a linked local package.
2. `dsh --profile smoke "Reply with hello."` completed with exit code 0 and printed the mock reply.
3. `DSH_HOME/cairnline/ledger/events.jsonl` contained `account.opened`, `budget.reserved` (conversation + session-title), `budget.settled` (actual usage for the conversation call; `estimated: true` for the title call that reported no usage).
4. Decompressing the session log showed the first `request/header` contained only the core tool set plus Cairnline meta-tools.

## Tool surface comparison (same headless profile, mock LLM, fresh session)

| Configuration | Resident tools in request | Estimated tool-schema tokens |
|---|---|---|
| Default DSH + bundle with `context.progressiveTools: false` | 27 | 5583 |
| Default DSH + bundle with `context.progressiveTools: true` | 22 | 4360 |

Delta: −5 tools (−18.5%), −1223 estimated tokens (−21.9%). Token estimate uses Cairnline's built-in CJK-aware estimator (ASCII/JSON schema dominated; tokenizer adapters may change absolute numbers). This profile has few built-in tools; profiles with large MCP catalogs hide many more schemas.

Baseline tools: apply_patch, cairnline_budget, cairnline_tool_activate, cairnline_tool_search, create_goal, edit, get_goal, glob, grep, job_kill, job_list, job_output, list_agents, pwsh, read, read_image, send_message, skill, subagent, subagent_fork, todo_write, update_goal, wait_agent, web_fetch, web_search, workflow, write.

Progressive tools: the same minus job_kill, job_list, job_output, read_image, workflow (hidden but retrievable with `cairnline_tool_search` + `cairnline_tool_activate`).

## Not verified in this smoke

- Live model providers (no network LLM calls were made).
- Tool-call activation round-trip inside a real DSH agent (covered by unit/plugin tests with a fake host).
- Redirect-hop SSRF validation, skill catalog replacement, multi-agent orchestration (M2/M3 scope).
