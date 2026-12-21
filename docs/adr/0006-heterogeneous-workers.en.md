> [中文](0006-heterogeneous-workers.md) | English

# ADR-0006: Heterogeneous Workers — First-Class Support for Non-DSH Agent Backends

- Status: Accepted
- Date: 2026-12-19
- Milestone: M0 decision; M3 delivers the first batch of adapters

## Background

DSH native subagents have in-process spawn/fork and external ACP/SDK execution, but external backends are one-shot, non-resumable, and have inconsistent capabilities. Users want Cairnline to support non-DSH agent backends as much as possible, so that workers from different harnesses can participate in the same mission's orchestration, budgeting, and verification.

## Decision

1. **Decouple workers from runtimes**: Cairnline's tasks, leases, budgets, evidence, and evaluation are governed by its own event log; workers are merely adapters that execute Attempts. DSH in-process subagents are the most feature-complete reference implementation, not the only backend.
2. **`WorkerAdapter` abstraction**: Inputs are the task brief, Handoff, workspace reference, budget and capability limits, and cancellation signal; outputs are the result (text / structured), evidence references, usage reporting (optional), and exit status. Adapters can declare capabilities:
   - Cancellation granularity (immediate / cooperative / best-effort)
   - Structured output support
   - Approval and tool policy pass-through (whether Cairnline policy is respected)
   - Isolation mode (none / worktree / container) and whether DSH is required
   - Max turns / session resumption support
3. **Integration forms**: The first targets are ACP-compatible backends, Codex CLI, Claude Code CLI, generic CLI (exit code + stdout convention), and HTTP services; implemented as separate adapter packages that can be enabled individually.
4. **One Attempt = one bounded external execution**: Does not rely on session continuation inside the external backend; continuity across Attempts is guaranteed by Cairnline's own **Handoff brief + workspace checkpoint (commit/diff) + evidence**. If an external backend supports session resumption it may declare and use it, but this is not a prerequisite.
5. **Degradation contract**: Features corresponding to missing capabilities are automatically disabled and recorded (e.g., without structured output, fall back to text + parser; if approvals cannot be passed through, default to "this adapter prohibits high-risk tools"; if cancellation is cooperative-only, mark `orphaned` after timeout and have the fence reject its submission).
6. **Equivalent constraints**: External workers are still subject to lease and fence tokens, the budget ledger (prefer their reported usage, otherwise estimate and mark `approx`), the effect ledger (non-idempotent side effects must be declared), evaluators, and read-only evaluation constraints.
7. **Adapters themselves are trusted code**: They run on the Host side and are managed by plugin signature/provenance and policy; the external tools they launch are treated as untrusted execution and run under the declared isolation mode (container by default).

## Consequences

- The integration surface expands, allowing the strengths of other harnesses (speed, specific tool ecosystems) to be used without giving up Cairnline's governance.
- Different backends behave differently: the capability matrix and degradation behavior must be documented, and evaluation reports must note the backend used.
- Compatibility and version drift across multiple adapters must be maintained; the first batch does not chase quantity—get ACP and one CLI right first.
