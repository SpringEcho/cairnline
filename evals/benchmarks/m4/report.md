# M4 benchmark pilot (v1)

- generated: 2026-12-21T04:26:45.950Z
- commit: 9e44eb9f419c02ec2e734588fa76f0a7a8c3c42b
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

- vanilla-DSH-vs-Cairnline real-task success rate (needs real-provider task fixtures)
- false completion rate on real tasks (needs independent task tests)
- costPerTask (multi-task provider usage/cost)
- meanRetries
- p95LatencyMs (task-level)
- meanPromptTokens (task-level)
- meanHumanInterventions
- real provider long-session recovery
- memory recall precision/coverage on labeled corpus

> Pilot aggregate only. Deterministic fixture pass rate is not a real-task A/B benchmark; real-DSH mock A/B measures tool surface and skill catalog only. Full vanilla-vs-Cairnline task baseline remains to be built.
