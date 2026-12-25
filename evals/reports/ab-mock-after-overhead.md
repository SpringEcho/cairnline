# Deterministic mock A/B smoke — vanilla DSH vs Cairnline

- generated: 2026-12-25T11:30:30.814Z
- DSH: 0.3.0-rc.2; Node: v26.15.0; provider: loopback mock LLM
- task: "Reply with hello."

| Variant | Exit | Resident tools | Estimated schema tokens | Skill catalog messages / skills / est. tokens | Session events | Ledger |
|---|---:|---:|---:|---|---:|---|
| vanilla DSH | 0 | 24 | 5318 | 1 / 7 / 1150 | 20 | — |
| DSH + Cairnline | 0 | 25 | 5064 | 1 / 7 / 396 | 20 | 2 reserved / 2 settled |

Delta: 1 tools, -254 estimated schema tokens (4.8% reduction).
Skill catalog delta: -754 estimated tokens (65.6% reduction) from a seeded 6-skill set with long descriptions.

> Short headless profile with a mock provider. It verifies the harness and a narrow tool-surface delta only; it does not satisfy M2 gate G3 (real vanilla DSH A/B with long auto-review sessions).
