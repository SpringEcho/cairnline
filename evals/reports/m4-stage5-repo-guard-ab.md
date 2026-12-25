# M4 stage-5 repo-guard real-provider same-budget orchestration A/B

- generated: 2026-12-25T18:51:00.401Z
- DSH 0.3.0-rc.2; Node v26.15.0; provider DeepSeek chat; task repo-guard (snapshot fe59b30 + ADR-0096 TASK.md; hidden guard tests 11); repeats/arm: 2; call budget ceiling: 3

| Arm | Passed / runs | Success rate | Mean model calls | Tokens in | Tokens out | Cost (micro-CNY) | Cost per solved (micro-CNY) | Mean duration ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| single-pass | 0/2 | 0 | 1 | 118087 | 74388 | 460921 | n/a | 158583 |
| verifier-retry | 2/2 | 1 | 2 | 168817 | 70790 | 504339 | 252170 | 170075 |
| best-of-n | 0/2 | 0 | 3 | 315167 | 226411 | 1376546 | n/a | 335168 |

## Per-run detail

| Arm | r | pass | calls | retries | feedback | candidates | tokens in/out | cost micro-CNY | ms | first failure |
|---|---:|---|---:|---:|---:|---:|---|---:|---:|---|
| single-pass | 1 | false | 1 |  |  |  | 63895/48742 | 290546 | 204557 | ✖ sensitiveFiles.extraPaths adds user-defined literal and regex paths across file, shell and delegation paths (1.8879ms) |
| single-pass | 2 | false | 1 |  |  |  | 54192/25646 | 170375 | 112609 | ✖ sensitiveFiles.extraPaths adds user-defined literal and regex paths across file, shell and delegation paths (1.8927ms) |
| verifier-retry | 1 | true | 2 | 1 | 1 |  | 83841/39395 | 268769 | 177071 |  |
| verifier-retry | 2 | true | 2 | 1 | 1 |  | 84976/31395 | 235570 | 163079 |  |
| best-of-n | 1 | false | 3 |  |  | 3 | 168582/107760 | 676965 | 324119 | ✖ sensitiveFiles.extraPaths adds user-defined literal and regex paths across file, shell and delegation paths (2.4592ms) |
| best-of-n | 2 | false | 3 |  |  | 3 | 146585/118651 | 699581 | 346217 | ✖ sensitiveFiles.extraPaths adds user-defined literal and regex paths across file, shell and delegation paths (2.2594ms) |

## Key finding

- Replication of ADR-0097 on a second real p<1 repo task: single-pass 0/2; verifier-retry 2/2 with exactly 2 calls / retries=1 / feedbackDeliveries=1 each (first failure evidence fixed the extraPaths bug); best-of-N 0/2 with 3 candidates each repeating the same extraPaths mistake without feedback.
- verifier-retry cost 504,339 vs single-pass 460,921 (+9.4%) for 2 solved; per solved 252,170. best-of-N cost 1,376,546 (~3.0x single-pass) and solved none.

> Pilot: second real repo-level task repo-guard (Cairnline snapshot fe59b30 + ADR-0096 TASK.md incl. extraPaths + Windows ADS addenda; worker hardens sensitive-files.js/engine.js/index.js; hidden tests = tests/sensitive-file-guard.test.js + tests/sensitive-file-guard-hardening.test.js, 11 tests), 2 repeats/arm, one model/day. single-pass 1 model call; verifier-retry up to 3 sequential attempts with hidden-test failure evidence fed back; best-of-N up to 3 isolated worktree candidates with early stop on pass and no feedback. Verifier is deterministic hidden tests. costMicros is a PriceTable estimate, not billing. Small sample: no statistical-significance claim.
