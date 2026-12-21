> [中文](0005-evaluator-and-budget.md) | English

# ADR-0005: Evaluator Default Model Separation; Execution/Evaluation Dual Sub-Account Budget Attribution

- Status: Accepted
- Date: 2026-12-19
- Milestone: M0 decision; M2 implements evaluator, M1 implements ledger structure first

## Background

Completion determination cannot rely on the execution model's self-report. If the evaluator shares the same context and model as the execution worker, it is prone to "grading its own homework"; fully mandating separation would limit deployment flexibility. If there is only one budget pool, the execution phase may burn through the quota and leave nothing for final verification; if evaluation is listed separately, it becomes disconnected from the mission's total budget.

## Decision

### Evaluation Model

1. **Separated by default**: The evaluator uses an independent provider/model configuration (`evaluator.route`), unrelated to the execution worker model; rubric, evidence, and review context are isolated from the execution context.
2. **Manually unifiable**: `evaluator.mode: unified` allows the evaluator to use the same model as execution. This choice is recorded in mission metadata and evaluation reports to ensure reproducibility and comparability; `separate` remains the default.
3. **Read-only**: The evaluator has no write tools by default; it can only read-only access workspace snapshots, evidence, and task context; deterministic checks run in an isolated environment.
4. **Traceable**: Each review records the evaluator identity (deterministic engine / LLM route and model version), evidence references, rationale, and timestamp.

### Budget Attribution

5. **Mission total is capped**, with two protective sub-accounts internally:
   - **Execution account**: 85% by default. Execution overhead such as worker model calls, tool calls, and context compilation.
   - **Evaluation account**: 15% by default (configurable). Resource consumption of deterministic checks and judge model calls.
6. Evaluation overhead is always recorded in the evaluation account and **rolled up to the mission total**; the mission hard cap applies to the sum of both.
7. **Isolation and protection**: The execution side must not draw from the evaluation account; evaluation account exhaustion → `blocked(reason=evaluator-budget-exhausted)`. Humans can adjust the ratio or add quota via an explicit `budget.limit_changed` (configurable to require secondary confirmation), with the event logged.
8. Reserve/settle semantics, ledger events, and price tables follow design document 9.2; both sub-accounts share the same protocol.
9. Remaining quota in the evaluation account is not automatically returned to the execution account (to avoid repeated encroachment causing verification starvation); whether to allow return is explicitly configured by policy, prohibited by default.

## Consequences

- Users can see a clear breakdown of "how much execution spent, how much verification spent."
- The configuration surface adds `evaluator.mode/route` and `budgets.split`; the UI needs to display the dual sub-accounts.
- Unified mode is available but explicitly marked as non-default; evaluation comparisons use separated mode as the baseline.
