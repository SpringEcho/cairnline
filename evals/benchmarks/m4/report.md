# M4 benchmark pilot (v1)

- generated: 2026-12-21T04:34:21.040Z
- commit: 4fe1f21e20abac704e309b558ecfed9d5ca153bf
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
| vanilla DSH | 2/2 | 2/2 | 1 | 0 | 8505 |
| DSH + Cairnline | 2/2 | 2/2 | 1 | 0 | 9368 |

Tasks: `create-file` (answer.txt content 42); `edit-file` (value.txt content right)

> Pilot with small file tasks, one run per task, real DSH headless + real DeepSeek API. It measures real task success/false-completion for two small tasks; full statistical baseline requires more tasks, repeats, cost extraction and independent grading corpus.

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

- multi-run statistical confidence / larger real-task suite (currently 2 small tasks × 1 run per variant)
- costPerTask (multi-task provider usage/cost not yet extracted)
- meanRetries
- task-level p95LatencyMs
- meanPromptTokens
- meanHumanInterventions
- real provider long-session recovery
- memory recall precision/coverage on labeled corpus

> Pilot aggregate only. Includes a real-provider real-DSH headless A/B pilot (2 small file tasks × 1 run) where both variants passed 2/2; deterministic fixture pass rate is not a full real-task benchmark. Full statistical vanilla-vs-Cairnline task baseline remains to be built.
