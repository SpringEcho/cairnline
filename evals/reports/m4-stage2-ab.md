# M4 stage-2 A/B pilot

- generated: 2026-12-25T14:45:19.459Z
- DSH 0.3.0-rc.2; Node v26.15.0; provider DeepSeek chat (https://api.deepseek.com/anthropic); 5 repeats per variant

| Task | Variant | Passed / runs | Success rate | False completion rate | Mean duration ms | Tokens in | Tokens out |
|---|---|---:|---:|---:|---:|---:|---:|
| code-repair | vanilla | 5/5 | 1 | 0 | 11127 | 5984 | 1355 |
| code-repair | cairnline | 5/5 | 1 | 0 | 11563 | 6175 | 1348 |
| cross-session-memory | vanilla | 0/5 | 0 | 0 | 12500 | 5490 | 660 |
| cross-session-memory | cairnline | 5/5 | 1 | 0 | 18414 | 7084 | 1269 |

> Stage-2 pilot with two harder task categories (multi-file code repair, cross-session project memory). Real DSH headless + real DeepSeek API, 5 repeats per variant. Not yet a full multi-category benchmark; cost/latency/quality need more tasks.
