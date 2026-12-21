> [中文](0008-capability-manifest.md) | English

# ADR-0008: Capability Manifests and Delegation Attenuation

- Status: Accepted
- Date: 2026-12-19
- Milestone: M0 decision; M1 minimal implementation, M2 formalization

## Context

Cairnline's workers may come from different plugins and external backends; the default policy can only cover built-in risks. Each executor needs to declare what capabilities it requires, and the policy must enforce them; child workers must not obtain permissions beyond those of their parent.

## Decision

1. **Tool declarations (M1)**: Tool metadata adds a `sideEffect` level (none / idempotent / non-idempotent), an optional compensator, required credential references, and required file/network scope declarations; the policy engine makes decisions and keeps records accordingly at `tools/pre-execute`.
2. **Plugin capability manifests (M2 formalization)**: Plugins/bundles declare the capabilities they request in a manifest (file scopes, network domains, tool sets, credential references, process/container backends), which are displayed at installation or enablement; the policy may reject or downgrade them; undeclared capabilities are denied by default rather than allowed by default.
3. **Worker capability sets**: Each worker explicitly receives a capability set at creation (inherited from the parent and only able to shrink); an external WorkerAdapter's capability declarations map to that set (for example, adapters that cannot pass through approvals disable high-risk tools by default).
4. **Delegation attenuation**: Child capabilities ⊆ parent capabilities; when escalation is needed, it goes through an explicit request and policy (which may require human approval), and an audit event is recorded.
5. **Evaluators**: Read-only capability set by default; must not write to the workspace and must not initiate external writes.
6. **Audit**: Capability grants/revocations/denials are all recorded as events; the Web panel can view the effective capability set of each task.

## Consequences

- Plugin authors need to declare capabilities; the documentation provides templates and migration guidance.
- Policy truly becomes part of the execution boundary rather than a "prompt constraint"; safer.
- Backward compatibility for default manifests must be handled well (conservative defaults when old plugins have no manifest).
