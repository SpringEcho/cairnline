# M4 stage-3 real-provider task A/B

- generated: 2026-12-25T12:58:48.944Z
- DSH 0.3.0-rc.2; Node v26.15.0; provider DeepSeek chat (https://api.deepseek.com/anthropic); 1 repeats per variant
- result: PASS

| Task | Variant | Passed / runs | Success rate | False completion rate | Mean duration ms | Tokens in | Tokens out | Cost (micro-CNY) |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| parallel-conflict | vanilla | 1/1 | 1 | 0 | 11369 | 2132 | 541 | 5020 |
| parallel-conflict | cairnline | 1/1 | 1 | 0 | 11263 | 2537 | 642 | 5840 |
| restart-resume | vanilla | 1/1 | 1 | 0 | 20673 | 2218 | 1236 | 8330 |
| restart-resume | cairnline | 1/1 | 1 | 0 | 16649 | 6920 | 832 | 10985 |

- restart-resume kill-missed runs: 0

> Stage-3 real-provider task A/B for parallel-conflict and restart-resume only. Vanilla DSH is allowed its own serial/one-shot strategy and is not penalised for lacking worktrees. restart-resume kills the DSH process tree mid-task and resumes the same DSH headless session via --session-id on BOTH variants; it measures real session continuation, not a synthetic mission-only shortcut. Small sample (repeats per variant); no stable performance claim.
