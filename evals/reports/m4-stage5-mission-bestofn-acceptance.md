# M4 stage-5 real-provider same-budget orchestration A/B pilot

- generated: 2026-12-25T20:05:14.518Z
- DSH 0.3.0-rc.2; Node v26.15.0; provider DeepSeek chat; repeats/arm: 1; call budget ceiling: 3

| Arm | Passed / runs | Success rate | Mean model calls | Tokens in | Tokens out | Cost (micro-CNY) | Cost per solved (micro-CNY) | Mean duration ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| mission-best-of-n | 1/1 | 1 | 2 | 4734 | 3395 | 19599 | 19599 | 16817 |

## Per-run detail

| Arm | r | pass | calls | retries | feedback | candidates | tokens in/out | cost micro-CNY | ms | first failure |
|---|---:|---|---:|---:|---:|---:|---|---:|---:|---|
| mission-best-of-n | 1 | true | 2 |  |  |  | 4734/3395 | 19599 | 16817 |  |

> Pilot: 1 synthetic verifiable tasks (repo-interval:45), 1 repeats per arm, one model/day. Arms share a 3-model-call ceiling (single-pass uses 1 call by definition; verifier-retry up to 3 sequential attempts with hidden-test failure evidence fed back; best-of-N up to 3 isolated worktree candidates with early stop on pass). Verifier is deterministic hidden tests, not a model judge. costMicros is a PriceTable estimate, not provider billing. Small sample: no statistical-significance claim.
