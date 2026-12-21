> [中文](0009-m11-budget-rollup-and-emergency-limits.md) | English

# ADR-0009: M1.1 Budget Emergency Limits, aux Sub-account Roll-up, and Metric Corrections

- Status: Accepted (default execution mode revised by ADR-0011: default `budget.mode: advisory` only records without hard blocking; when `enforce`, the hard limits and roll-up in this ADR take full effect)
- Date: 2026-12-20
- Milestone: M1.1 (`0.1.1-alpha.0`), constrains M2's Mission budget implementation

## Background

On 2026-12-20, after enabling Cairnline in the live `web` profile, an old long session was locked out within a single turn by two layers of default behavior (full evidence in `docs/incidents/2026-12-20-cairnline-live-lockout-and-repair.md`):

1. Progressive disclosure constructed an allow-list from an incomplete host directory, cutting the tool surface from 115 to 4;
2. The default single-pool budget of `tokensIn = 5,000,000` only lasted 7 steps on a session with ~470k input tokens per request and `auto-review` consuming another ~160–170k tokens per tool call; the budget gate in `tools/pre-execute` also blocked the self-rescue path.

The incident fix (`0.1.1-alpha.0`) raised the budget to `100M/2M` and moved auxiliary calls to a separate `<session>:aux` account. On review, it was found that although this fix stopped the bleeding, it **deviated from the original design's total budget semantics**: the main account and aux each had 100M with no roll-up between them, so the actual spend could reach 200M; meanwhile it still claimed "exact token metering" and that M1 was complete, which did not match design G2/G5/G7. This ADR records the corrected semantics.

## Decision

### 1. Emergency default limits retained, but as a session total

M1.1 default session (parent) account limits:

| Bucket | Default value | Hard blocking |
|---|---|---|
| `tokensIn` | 100,000,000 | Yes (checked at `llm/stream` reservation) |
| `tokensOut` | 2,000,000 | Yes |
| `costMicros` | 50,000,000 | Non-zero cost is produced and checked only when a route price table is configured |
| `toolCalls` | 5,000 | Takes effect indirectly via the reservation cycle (deducted first, checked at the next reservation) |
| `wallMs` | 24h | **M1.1 display only, no hard blocking**; wire up in M2 after wall-clock semantics are defined |

These values are incident stopgap values, not tuning conclusions based on a baseline; M2 must re-evaluate on a real evaluation baseline and record a new ADR.

### 2. Main account is the parent account; aux is a child account and rolls up

- `session:<id>` is the session total account and also the direct accounting account for conversation calls.
- Auxiliary calls (`auto-review`, `session-title`, etc., `budget.auxiliaryPurposes`, default `['*']` matching all non-`conversation` purposes) are recorded in the child account `session:<id>:aux`, with `parentId` pointing to `session:<id>`.
- The child account has an independent sub-limit: default `auxiliaryShare = 0.2` (20% of the session default limit), overridable per bucket via `auxiliaryLimit`.
- `BudgetLedger.reserve()` checks the requesting account and all its ancestors: an ancestor's used quota is aggregated over the **entire subtree** (itself + all descendants). Therefore main + aux combined must not exceed the main account total; aux itself must not exceed its sub-limit either.
- `BudgetLedger.status()` returns subtree aggregates for the parent account (`settled`/`reserved`/`remaining`/`childAccountIds`), and exposes the parent account's own direct spend via `ownSettled`/`ownReserved`.
- **Historical ledgers are not rewritten**: `<session>:aux` events opened before the fix have no `parentId`; the ledger infers the parent account by the `:aux` suffix during reduction, so old logs still participate in roll-up; aux accounts written in new rounds explicitly record `parentId`.

### 3. Budget is only blocked where spending occurs; recovery must be done by a human

- The tool layer (`tools/pre-execute`) no longer rejects tool calls due to budget, avoiding a situation where the model has no tools left to read the ledger or write a repair script.
- Hard blocking only occurs at `reserve()` in `llm/stream`: if insufficient, `CAIRNLINE_BUDGET_EXHAUSTED` is thrown; this state itself is persistent and does not auto-revive.
- The only adjustment entry point is the human CLI `scripts/budget-admin.mjs` (appends a `budget.limit_changed` event and audits it), and requires unloading the plugin or stopping DSH first, then reloading/restarting so the in-memory state is re-reduced. No self-service limit-raising tool is exposed to the model.
- Fixing existing accounts does not rewrite history: use `budget-admin.mjs` to append limit events; the main account of old session `916cc06c` has been explicitly raised from 5M/1M to 100M/2M.

### 4. Metric corrections (do not overstate what M1 has delivered)

- **Token metering**: what is built in is a CJK-aware estimator (CJK ~1 token/char, others ~4 chars/token) + a pluggable tokenizer adapter + usage calibration records; there is no built-in exact tokenizer, nor proof that error is ≤ 3% on supported routes. G5's exact metering acceptance is deferred to M2.
- **Skill progressive disclosure**: still a library-level helper, has not replaced DSH's built-in skill directory; M1's "tool/skill progressive disclosure" only completed the tool side, skill wiring is deferred to M2.
- **Evaluation baseline**: the baseline column of the existing 11 deterministic fixtures is a naive behavior control, not real A/B trajectories of vanilla DSH; G7's real baseline is deferred to M2. The headless mock's 27→22 tools / 5583→4360 estimated tokens is only a narrow validation and cannot be treated as an overall benchmark.
- **Release status**: M1 is marked as "partially complete (alpha.0 + M1.1 hardening)" until the above debts have acceptance evidence.

### 5. Constraints on M2

- M2's Mission budget must be an explicit parent account (e.g. `mission:<id>:total`), uniformly covering all child accounts such as execution, evaluation, and aux; independent envelopes with no roll-up must not appear again.
- Evaluation/execution/aux sub-limits are derived from or constrained by the mission total; adjusting any limit must not bypass the total.
- Cost dimension: either integrate a real price table and give monetary cost in the baseline, or explicitly mark `costMicros` as not enabled; the duration dimension needs a renewable wall-clock window defined before hard blocking.

## Consequences

- **Positive**: main + aux combined is once again capped by a single total; aux still has an independent sub-limit preventing review from eating the whole pool; old ledgers are compatible; tools are not simultaneously locked out by budget; documentation matches actual capability.
- **Costs/limitations**: budget is still per-session (`shared` is used for sessionless calls), not per-mission; M1.1's `costMicros` (no price table by default) and `wallMs` do not constitute real hard limits; `auxiliaryShare`/emergency limits are empirical values.
- **Unresolved**: the context itself is still resent at 470k+ tokens; real cost reduction must wait for M2's context compiler, structured compaction, and evaluation baseline, and cannot be replaced by raising limits.
