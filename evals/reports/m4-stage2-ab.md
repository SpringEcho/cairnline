# M4 stage-2 A/B pilot

- generated: 2026-12-21T04:59:56.123Z
- DSH 0.3.0-rc.2; Node v26.15.0; provider DeepSeek chat (https://api.deepseek.com/anthropic); 3 repeats per variant

| Task | Variant | Passed / runs | Success rate | False completion rate | Mean duration ms | Tokens in | Tokens out |
|---|---|---:|---:|---:|---:|---:|---:|
| code-repair | vanilla | 3/3 | 1 | 0 | 11923 | 4216 | 821 |
| code-repair | cairnline | 3/3 | 1 | 0 | 12291 | 4025 | 1008 |
| cross-session-memory | vanilla | 1/3 | 0.3333333333333333 | 0.3333333333333333 | 83343 | 129774 | 17691 |
| cross-session-memory | cairnline | 3/3 | 1 | 0 | 77291 | 101964 | 17497 |

> Stage-2 pilot with two harder task categories (multi-file code repair, cross-session project memory). Real DSH headless + real DeepSeek API, 3 repeats per variant. Not yet a full multi-category benchmark; cost/latency/quality need more tasks.
