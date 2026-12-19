# Deterministic mock A/B smoke — vanilla DSH vs Cairnline

- generated: 2026-12-19T16:56:07.080Z
- DSH: 0.3.0-rc.2; Node: v26.15.0; provider: loopback mock LLM
- task: "Reply with hello."

| Variant | Exit | Resident tools | Estimated schema tokens | Session events | Ledger |
|---|---:|---:|---:|---:|---|
| vanilla DSH | 0 | 24 | 5318 | 20 | — |
| DSH + Cairnline | 0 | 22 | 4360 | 20 | 2 reserved / 2 settled |

Delta: -2 tools, -958 estimated schema tokens (18% reduction).

> Short headless profile with a mock provider. It verifies the harness and a narrow tool-surface delta only; it does not satisfy M2 gate G3 (real vanilla DSH A/B with long auto-review sessions).
