> [中文](0011-budget-advisory-by-default.md) | English

# ADR-0011: Change budget default to advisory (accounting only, no hard blocking), hard limits opt-in

- Status: Accepted
- Date: 2026-12-20
- Revision scope: Revises the default enforcement behavior of Article 3 of ADR-0009 (no longer hard-blocks in `llm/stream` by default). ADR-0009's parent-child account rollup, historical `:aux` inference, manual recovery, and default limit values are retained; they take full effect under `budget.mode: enforce`.

## Background

- In the live incident on 2026-12-20, the 5M hard limit was hit in 7 steps on a long session (about 470k input tokens per call + auto-review about 160–170k), and the tool layer also refused calls, leaving the session unable to recover itself.
- The incident fix and ADR-0009 raised the default limits to 100M/2M and rolled up child accounts, but this long session developing Cairnline had still used 58,762,433 / 100,000,000 (58.8%) after 10 hours. For a session that "continuously develops the same harness," any fixed token hard limit will sooner or later become an obstacle again; limits guard against abnormal runaway behavior and should not interfere with normal long tasks and development.
- Conclusion: **The ledger, soft thresholds, and manual recovery are essential; hard limits are an optional fuse and should not be enforced by default.**

## Decision

1. **Add `budget.mode`**: `'advisory'` (default) or `'enforce'`.
   - `advisory`: Each `llm/stream` still does `reserve` → `settle/release`, and events are fully written to JSONL; `status()` still computes limits/remaining/pressure/hardExceeded as reference, but `reserve()` does not reject due to limits, does not produce budget-type `reserve_denied`, and the model stream will not throw `CAIRNLINE_BUDGET_EXHAUSTED` due to budget. Tool calls are, as always, not blocked by budget.
   - `enforce`: Explicitly opts into hard limits; follows ADR-0009's parent-child account subtree rollup and `llm/stream` reservation blocking; the over-limit error message prompts to use `scripts/budget-admin.mjs` to manually adjust limits and then reload.
2. **Do not rewrite historical ledgers**: Limits stored in existing session accounts (such as 100M/2M for old sessions) remain unchanged; switching to advisory only changes whether blocking occurs; `cairnline_budget` output adds a `mode=` line, and advisory explicitly marks `limits shown for information only; not enforced`. If later changed to `enforce`, enforcement follows the limits already stored in the ledger with rollup.
3. **Default suitable for self-use/development**: The bundle defaults to `mode: advisory`; deployments needing strong budget guardrails explicitly write `budget: { mode: enforce }` in the profile's `cairnline` configuration.
4. **M2 mission budgets still hold**: In the future, when users explicitly give a mission/task budget, forced stopping can be enabled per task; the default session-level hard limit does not return. Soft threshold reminders, ledger, and cost/duration semantics are still handled per ADR-0009/0010.
5. This change does not alter the G1–G8 goals or the four gates of ADR-0010.

## Consequences

- Positive: Development/long sessions will not be locked out due to budget; ledger and cost visibility are not lost; deployments needing hard limits can still opt in with one setting.
- Cost: Under the default configuration, abnormally runaway LLM loops will not be automatically blocked by Cairnline (only by the user/external budget/interruption); therefore the ledger and soft threshold reminders are more important, and public/multi-user deployments should explicitly use `mode: enforce` or wait for M2 mission-level budgets.
- Implementation: `src/config.js` defaults to `budget.mode = 'advisory'`; `BudgetLedger.reserve(..., { enforce: false })` skips limit checks but still records reservations; `llm/stream` in `src/index.js` passes `enforce: mode === 'enforce'`; tests cover that default advisory does not block and still accounts, while explicit enforce still blocks.
