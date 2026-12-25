# M4 stage-5 real-provider same-budget orchestration A/B pilot

- generated: 2026-12-25T16:39:20.536Z
- DSH 0.3.0-rc.2; Node v26.15.0; provider DeepSeek chat; repeats/arm: 2; call budget ceiling: 3

| Arm | Passed / runs | Success rate | Mean model calls | Tokens in | Tokens out | Cost (micro-CNY) | Cost per solved (micro-CNY) | Mean duration ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| single-pass | 6/6 | 1 | 1 | 8966 | 34660 | 153236 | 25539 | 30487 |
| verifier-retry | 6/6 | 1 | 1 | 8401 | 34353 | 150865 | 25144 | 29436 |
| best-of-n | 6/6 | 1 | 2 | 19785 | 67380 | 302456 | 50409 | 38494 |

## Per-run detail

| Arm | r | pass | calls | tokens in/out | cost micro-CNY | ms | first failure |
|---|---:|---|---:|---|---:|---:|---|
| single-pass | 1 | true | 1 | 1404/2837 | 13602 | 19697 |  |
| single-pass | 2 | true | 1 | 2496/7177 | 32801 | 39685 |  |
| verifier-retry | 1 | true | 1 | 2995/8181 | 37565 | 41943 |  |
| verifier-retry | 2 | true | 1 | 1012/4089 | 17924 | 23801 |  |
| best-of-n | 1 | true | 2 | 4778/12134 | 56547 | 37877 |  |
| best-of-n | 2 | true | 2 | 3745/16064 | 71411 | 62963 |  |
| single-pass | 1 | true | 1 | 814/1991 | 9088 | 13699 |  |
| single-pass | 2 | true | 1 | 2000/12029 | 51665 | 51698 |  |
| verifier-retry | 1 | true | 1 | 951/5235 | 22493 | 26648 |  |
| verifier-retry | 2 | true | 1 | 967/8618 | 36174 | 39547 |  |
| best-of-n | 1 | true | 2 | 2701/8875 | 39722 | 28230 |  |
| best-of-n | 2 | true | 2 | 3701/10749 | 48783 | 37044 |  |
| single-pass | 1 | true | 1 | 1131/5087 | 22224 | 29425 |  |
| single-pass | 2 | true | 1 | 1121/5539 | 23856 | 28720 |  |
| verifier-retry | 1 | true | 1 | 1024/3891 | 17133 | 20497 |  |
| verifier-retry | 2 | true | 1 | 1452/4339 | 19576 | 24182 |  |
| best-of-n | 1 | true | 2 | 2608/8203 | 36887 | 29354 |  |
| best-of-n | 2 | true | 2 | 2252/11355 | 49106 | 35495 |  |

> Pilot: 3 synthetic verifiable tasks (parse-duration:51, eval-expr:48, semver:53), 2 repeats per arm, one model/day. Arms share a 3-model-call ceiling (single-pass uses 1 call by definition; verifier-retry up to 3 sequential attempts with hidden-test failure evidence fed back; best-of-N up to 3 isolated worktree candidates with early stop on pass). Verifier is deterministic hidden tests, not a model judge. costMicros is a PriceTable estimate, not provider billing. Small sample: no statistical-significance claim.
