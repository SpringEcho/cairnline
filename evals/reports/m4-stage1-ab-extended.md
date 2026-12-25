# M4 real-provider task A/B pilot (stage 1)

- generated: 2026-12-25T13:31:12.238Z
- DSH: 0.3.0-rc.2; Node: v26.15.0; provider: DeepSeek chat (https://api.deepseek.com/anthropic); credential: env only
- design: 5 tasks × 6 repeats × 2 variants

| Variant | Completed | Passed | Task success rate | 95% Wilson CI | False completion rate | Mean duration ms | Stdev ms | Tokens in | Tokens out | Total cost (micro-CNY) | Mean cost/run |
|---|---:|---:|---:|---|---:|---:|---:|---:|---:|---:|---:|
| vanilla DSH | 30/30 | 30/30 | 1 | [0.8865, 1] | 0 | 8097 | 1637 | 27642 | 5278 | 60444 | 2015 |
| DSH + Cairnline | 30/30 | 30/30 | 1 | [0.8865, 1] | 0 | 8449 | 1140 | 26173 | 5795 | 60257 | 2009 |

## Per-task pass counts

| Task | Variant | Passed / runs |
|---|---|---:|
| create-file | vanilla | 6/6 |
| edit-file | vanilla | 6/6 |
| create-json | vanilla | 6/6 |
| append-file | vanilla | 6/6 |
| multi-file-create | vanilla | 6/6 |
| create-file | cairnline | 6/6 |
| edit-file | cairnline | 6/6 |
| create-json | cairnline | 6/6 |
| append-file | cairnline | 6/6 |
| multi-file-create | cairnline | 6/6 |

## Not measured

- statistical significance with larger task corpus (stage-1 pilot is 5 small tasks × 6 repeats)
- human interventions
- recovery on real provider long sessions
- memory recall precision/coverage on labeled corpus
- multi-file refactoring/conflict/long-context/security task categories
- provider-side billing reconciliation (costMicros estimated with official PriceTable)

> Stage-1 pilot: real DSH headless + real DeepSeek API, 5 small file tasks × 6 repeats per variant. Real success/false-completion/latency/token/cost metrics extracted from session logs; larger task corpus and additional categories remain for stage 2.

## Output-token attribution (instrumented from session logs)

| Variant | Assistant messages | Reasoning chars | Text chars | Tool-call arg chars | Tool calls | Tool errors | Tool calls by name |
|---|---:|---:|---:|---:|---:|---:|---|
| vanilla | 89 | 6337 | 120 | 4991 | 65 | 0 | write×28, read×22, glob×1, edit×4, pwsh×8, apply_patch×2 |
| cairnline | 85 | 7418 | 120 | 6470 | 60 | 0 | write×19, read×28, edit×5, apply_patch×6, pwsh×2 |

> Char counts are lengths of the assistant content blocks recorded in each DSH session log (reasoning text / final text / tool-call arguments). They are diagnostic attribution aids, not token counts; provider output tokens also include hidden reasoning and formatting overhead.
