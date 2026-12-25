# M4 real-provider task A/B pilot (stage 1)

- generated: 2026-12-25T13:22:39.165Z
- DSH: 0.3.0-rc.2; Node: v26.15.0; provider: DeepSeek chat (https://api.deepseek.com/anthropic); credential: env only
- design: 5 tasks × 3 repeats × 2 variants

| Variant | Completed | Passed | Task success rate | 95% Wilson CI | False completion rate | Mean duration ms | Stdev ms | Tokens in | Tokens out | Total cost (micro-CNY) | Mean cost/run |
|---|---:|---:|---:|---|---:|---:|---:|---:|---:|---:|---:|
| vanilla DSH | 15/15 | 15/15 | 1 | [0.7961, 1] | 0 | 8216 | 1941 | 13882 | 2638 | 30068 | 2005 |
| DSH + Cairnline | 15/15 | 15/15 | 1 | [0.7961, 1] | 0 | 9085 | 2860 | 13441 | 2831 | 30404 | 2027 |

## Per-task pass counts

| Task | Variant | Passed / runs |
|---|---|---:|
| create-file | vanilla | 3/3 |
| edit-file | vanilla | 3/3 |
| create-json | vanilla | 3/3 |
| append-file | vanilla | 3/3 |
| multi-file-create | vanilla | 3/3 |
| create-file | cairnline | 3/3 |
| edit-file | cairnline | 3/3 |
| create-json | cairnline | 3/3 |
| append-file | cairnline | 3/3 |
| multi-file-create | cairnline | 3/3 |

## Not measured

- statistical significance with larger task corpus (stage-1 pilot is 5 small tasks × 3 repeats)
- human interventions
- recovery on real provider long sessions
- memory recall precision/coverage on labeled corpus
- multi-file refactoring/conflict/long-context/security task categories
- provider-side billing reconciliation (costMicros estimated with official PriceTable)

> Stage-1 pilot: real DSH headless + real DeepSeek API, 5 small file tasks × 3 repeats per variant. Real success/false-completion/latency/token/cost metrics extracted from session logs; larger task corpus and additional categories remain for stage 2.

## Output-token attribution (instrumented from session logs)

| Variant | Assistant messages | Reasoning chars | Text chars | Tool-call arg chars | Tool calls | Tool errors | Tool calls by name |
|---|---:|---:|---:|---:|---:|---:|---|
| vanilla | 43 | 2562 | 60 | 3103 | 30 | 0 | pwsh×4, read×9, write×14, edit×3 |
| cairnline | 44 | 3600 | 103 | 3021 | 30 | 0 | write×10, read×12, glob×2, edit×2, apply_patch×3, pwsh×1 |

> Char counts are lengths of the assistant content blocks recorded in each DSH session log (reasoning text / final text / tool-call arguments). They are diagnostic attribution aids, not token counts; provider output tokens also include hidden reasoning and formatting overhead.
