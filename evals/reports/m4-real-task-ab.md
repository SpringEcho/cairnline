# M4 real-provider task A/B pilot

- generated: 2026-12-21T04:32:58.320Z
- DSH: 0.3.0-rc.2; Node: v26.15.0; provider: DeepSeek chat (https://api.deepseek.com/anthropic); credential: env only

| Variant | Completed | Passed | Task success rate | False completion rate | Mean duration ms |
|---|---:|---:|---:|---:|---:|
| vanilla DSH | 2/2 | 2/2 | 1 | 0 | 8505 |
| DSH + Cairnline | 2/2 | 2/2 | 1 | 0 | 9368 |

## Per-task runs

| Task | Variant | Exit | Verdict | False completion | Duration ms |
|---|---|---:|---|---:|---:|
| create-file | vanilla | 0 | pass | false | 7889 |
| edit-file | vanilla | 0 | pass | false | 9120 |
| create-file | cairnline | 0 | pass | false | 9272 |
| edit-file | cairnline | 0 | pass | false | 9464 |

## Not measured

- multi-run statistical confidence (this pilot is one run per task)
- costPerTask (provider usage/cost not extracted from this headless session)
- meanRetries
- task-level p95LatencyMs
- meanPromptTokens
- meanHumanInterventions
- recovery on real provider long sessions
- memory recall precision/coverage

> Pilot with small file tasks, one run per task, real DSH headless + real DeepSeek API. It measures real task success/false-completion for two small tasks; full statistical baseline requires more tasks, repeats, cost extraction and independent grading corpus.
