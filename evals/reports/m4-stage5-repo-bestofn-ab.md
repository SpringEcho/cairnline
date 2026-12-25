# M4 stage-5 repo-bestofn real-provider same-budget orchestration A/B

- generated: 2026-12-25T17:54:49.928Z
- DSH 0.3.0-rc.2; Node v26.15.0; provider DeepSeek chat; task repo-bestofn (snapshot 9c4c00c + ADR-0094; hidden tests tests/best-of-n.test.js); repeats/arm: 2; call budget ceiling: 3

| Arm | Passed / runs | Success rate | Mean model calls | Tokens in | Tokens out | Cost (micro-CNY) | Cost per solved (micro-CNY) | Mean duration ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| single-pass | 0/2 | 0 | 1 | 149453 | 124232 | 741490 | n/a | 267467 |
| verifier-retry | 2/2 | 1 | 2 | 273141 | 119627 | 865091 | 432546 | 339543 |
| best-of-n | 0/2 | 0 | 3 | 520522 | 322740 | 2150774 | n/a | 546701 |

## Per-run detail

| Arm | r | pass | calls | retries | feedback | candidates | tokens in/out | cost micro-CNY | ms | first failure |
|---|---:|---|---:|---:|---:|---:|---|---:|---:|---|
| single-pass | 1 | false | 1 |  |  |  | 84736/63095 | 389414 | 283088 | ✖ BestOfNExecutor: stopOnPass=false evaluates all candidates and picks highest score; cost cap stops launching (3943.3248ms) |
| single-pass | 2 | false | 1 |  |  |  | 64717/61137 | 352076 | 251846 | ✖ BestOfNExecutor: stopOnPass=false evaluates all candidates and picks highest score; cost cap stops launching (6307.7147ms) |
| verifier-retry | 1 | true | 2 | 1 | 1 |  | 128935/59471 | 423554 | 341592 |  |
| verifier-retry | 2 | true | 2 | 1 | 1 |  | 144206/60156 | 441537 | 337493 |  |
| best-of-n | 1 | false | 3 |  |  | 3 | 274714/170252 | 1134469 | 562077 | ✖ BestOfNExecutor: stopOnPass=false evaluates all candidates and picks highest score; cost cap stops launching (3598.491ms) |
| best-of-n | 2 | false | 3 |  |  | 3 | 245808/152488 | 1016305 | 531325 | ✖ BestOfNExecutor: stopOnPass=false evaluates all candidates and picks highest score; cost cap stops launching (3727.3658ms) |

## Mission-level runtime evidence (verifier-retry arm)

- Both verifier-retry runs: MissionRuntime task completed, `retries=1`, `feedbackDeliveries=1` (the first failed evaluation evidence was passed into the second attempt); model calls per run = 2; final verdict pass.
- single-pass: 0/2 (both failed hidden test 2: stopOnPass=false / cost-cap candidate accounting).
- best-of-N: 0/2 with candidatesStarted=3 each; all candidates repeated the same misinterpretation without feedback.

> Pilot: repo-level real task repo-bestofn (Cairnline snapshot 9c4c00c + ADR-0094 TASK.md; implement BestOfNExecutor + MissionDriver.runBestOfN + AutoPilotRunner.runBestOfN; hidden tests = tests/best-of-n.test.js, 5 tests), 2 repeats/arm, one model/day. single-pass 1 model call; verifier-retry up to 3 sequential attempts with hidden-test failure evidence fed back; best-of-N up to 3 isolated worktree candidates with early stop on pass and no feedback. Verifier is deterministic hidden tests. costMicros is a PriceTable estimate, not billing. Small sample: no statistical-significance claim.
