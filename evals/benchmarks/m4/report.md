# M4 benchmark pilot (v1)

- generated: 2026-12-21T04:43:29.321Z
- commit: 829b2b0cbe32772d3347382dc4175e7b2ea451a2
- DSH: 0.3.0-rc.2; Node: v26.15.0

## Real DSH headless A/B (mock provider, tool-surface pilot)

| Metric | vanilla DSH | DSH + Cairnline | delta |
|---|---:|---:|---:|
| exit code | 0 | 0 | — |
| resident tools | 24 | 29 | +5 |
| estimated schema tokens | 5318 | 5456 | +138 (-2.6%) |
| skill catalog tokens | 1150 | 396 | -754 (65.6%) |
| wall time ms | 34201 | 6252 | — |

> Short headless profile with a mock provider. It verifies the harness and a narrow tool-surface delta only; it does not satisfy M2 gate G3 (real vanilla DSH A/B with long auto-review sessions).

## Real-provider real-task A/B pilot (vanilla DSH vs Cairnline)

- provider: DeepSeek chat (https://api.deepseek.com/anthropic); DSH 0.3.0-rc.2; Node v26.15.0

| Variant | Completed | Passed | Task success rate | False completion rate | Mean duration ms |
|---|---:|---:|---:|---:|---:|
| vanilla DSH | 15/15 | 15/15 | 1 | 0 | 8899 |
| DSH + Cairnline | 15/15 | 15/15 | 1 | 0 | 10797 |

Tasks: `create-file` (answer.txt content 42); `edit-file` (value.txt content right); `create-json` (config.json {mode:prod,retries:3}); `append-file` (log.txt lines start then done); `multi-file-create` (src/a.txt=alpha and src/b.txt=beta)

> Stage-1 pilot: real DSH headless + real DeepSeek API, 5 small file tasks × 3 repeats per variant. Real success/false-completion/latency/token/cost metrics extracted from session logs; larger task corpus and additional categories remain for stage 2.

## Deterministic Cairnline acceptance fixtures (not a vanilla task A/B)

- container parallel repair: PASS (4 tasks, maxConcurrent=2, integrated=4)
- restart/resume: PASS (2 merge results; old=orphaned, new=settled)
- neural embedding: PASS; similarities relevant=0.8516, unrelated=0.7352
- external provider connectivity: PASS (DeepSeek chat=true, Bailian embedding=true)

## Regression-gate metrics (partial baseline)

```json
{
  "samples": 6,
  "taskSuccessRate": 1,
  "falseCompletionRate": 0,
  "crashRecoveryRate": 1,
  "meanToolErrors": 0,
  "securityLeaks": 0
}
```

## Not yet measured (honest gaps)

- larger task corpus beyond stage-1 pilot (currently 5 small tasks × 3 repeats per variant)
- costPerTask (multi-task provider usage/cost not yet extracted)
- meanRetries
- task-level p95LatencyMs
- meanPromptTokens
- meanHumanInterventions
- real provider long-session recovery
- memory recall precision/coverage on labeled corpus

> Pilot aggregate only. Includes a stage-1 real-provider real-DSH headless A/B pilot (5 small file tasks × 3 repeats × 2 variants) where both variants passed 15/15; deterministic fixture pass rate is not a full real-task benchmark. Full stage-2 task-corpus baseline remains to be built.
