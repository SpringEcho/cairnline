> [中文](0007-workflow-engine.md) | English

# ADR-0007: Orchestration Engine — Minimal In-House Persistent State Machine

- Status: Accepted
- Date: 2026-12-19
- Milestone: M0 decision; M1 basic events/state machine, M2-M3 workflows

## Context

DSH's `dsh-workflow` only supports foreground collection, has no checkpoints/recovery, no nesting, no token budget, and is in an experimental state (rc-phase APIs may drift). Cairnline's persistent workflows require node-level checkpoints, recovery, budgets, and retries.

## Decision

1. **Minimal in-house persistent state machine**, with Cairnline's own event log as the source of truth (ADR-0002). The engine does only a small number of clearly defined things: advance according to DAG readiness, state transition CAS, node checkpoints, failure classification and bounded retries, cancellation propagation.
2. **Borrow, don't depend**: reference DSH workflow's scripting experience and PTC semantics, but do not depend on experimental packages such as `dsh-workflow*`; orchestration persistence, budgets, and leases are Cairnline's own responsibility.
3. **Pluggable node executors**: node types include at least worker tasks, evaluation, conflict resolution, and human questions; each executor is stateless, with all state in the event log.
4. **Idempotency and write-before-do**: each transition writes the event first before triggering side effects; duplicate delivery is deduplicated by the state machine; external side effects go through the effect ledger.
5. **Scope control**: M1 only does the Mission/Task state machine and events; M2 connects worker task nodes and evaluation nodes; M3 completes parallel DAGs, retry classification, Handoff, worktree and container workers, and the merge queue. Template saving/visual editing, etc., no earlier than 1.0.
6. **Re-evaluation clause**: if, before M2, a prototype proves that directly reusing the DSH workflow package is better (e.g., upstream releases persistence capabilities), this clause must be explicitly superseded by a new ADR.

## Consequences

- Correctness testing of the in-house state machine (crash points, concurrency, idempotency) is our own responsibility, increasing the testing burden.
- In exchange, we gain full control over persistence, budget, and recovery semantics, and reduce coupling to rc-phase experimental packages.
