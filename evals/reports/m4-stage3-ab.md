# M4 stage-3 real-provider task A/B

- generated: 2026-12-25T13:18:06.089Z
- DSH 0.3.0-rc.2; Node v26.15.0; provider DeepSeek chat (https://api.deepseek.com/anthropic); 3 repeats per variant
- result: PASS

| Task | Variant | Passed / runs | Success rate | False completion rate | Mean duration ms | Tokens in | Tokens out | Cost (micro-CNY) |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| parallel-conflict | vanilla | 3/3 | 1 | 0 | 12328 | 5846 | 1616 | 14360 |
| parallel-conflict | cairnline | 3/3 | 1 | 0 | 11899 | 4940 | 1242 | 11436 |
| restart-resume | vanilla | 3/3 | 1 | 0 | 19767 | 5624 | 2931 | 20075 |
| restart-resume | cairnline | 3/3 | 1 | 0 | 23290 | 6558 | 3486 | 23411 |

- restart-resume kill-missed runs: 0

> Stage-3 real-provider task A/B for parallel-conflict and restart-resume only. Vanilla DSH is allowed its own serial/one-shot strategy and is not penalised for lacking worktrees. restart-resume kills the DSH process tree mid-task and resumes the same DSH headless session via --session-id on BOTH variants; it measures real session continuation, not a synthetic mission-only shortcut. Small sample (repeats per variant); no stable performance claim.
