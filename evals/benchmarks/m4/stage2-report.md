# M4 Stage-2 benchmark summary

- generated: 2026-12-25T14:45:27.610Z
- verdict: gaps=cross-session-memory; no-gaps=code-repair; regressions=none; capability-only=parallel-conflict, restart-resume, security-policy

| Category | Evidence type | Result | Notes |
|---|---|---|---|
| code-repair | real-provider real-DSH A/B (5 repeats/variant) | no-gap | code-repair: Cairnline 5/5 vs vanilla 5/5; no success-rate gap; mean latency 11563ms vs 11127ms (1.04x); estimated cost 14563 vs 14212 micro-CNY (1.02x); tokensOut 1348 vs 1355 (0.99x); small sample (5 repeats/variant) — scaffold does not raise the model capability ceiling. |
| cross-session-memory | real-provider real-DSH A/B (5 repeats/variant, clean transcript isolation) | gap | cross-session-memory: Cairnline 5/5 vs vanilla 0/5; Cairnline success-rate gap +100.0%; mean latency 18414ms vs 12500ms (1.47x); estimated cost 14661 vs 9360 micro-CNY (1.57x); tokensOut 1269 vs 660 (1.92x); vanilla has no bundled memory facility (honest UNAVAILABLE is not false completion). |
| parallel-conflict | deterministic component acceptance (QEMU microVM workers + worktrees + MergeQueue) | cairnline-only | 4 real QEMU microVM workers, concurrency 2, conflicting shared.txt resolved, 4 branches integrated; vanilla has no equivalent, not a head-to-head win. |
| restart-resume | deterministic component acceptance + real DSH host SIGKILL loopback smoke | cairnline-only | Restart/orphan recovery and epoch retry pass deterministically; real DSH host SIGKILL smoke passes with scripted loopback provider; vanilla lacks mission recovery workflow. |
| long-context/compaction | real DSH headless mock A/B tool-surface + deterministic compactor tests | context-efficiency-evidence | Headless mock A/B: resident tools 24 vanilla vs 25 Cairnline (+1); schema tokens 5318→5064 (-254, -4.8%); skill catalog tokens 1150→396 (-65.6%) in seeded mock. Real long-context task A/B not yet run. |
| security-policy | deterministic eval suite (g3-security) | cairnline-only | Deterministic security fixtures pass 4/4; no real head-to-head DSH policy task yet. |
| memory-embedding | local neural embedding smoke | capability-evidence | Real CPU e5-small INT8 ONNX smoke PASS; Chinese query semantic recall works; vanilla has no bundled embedding service. |

## Honest interpretation

- code-repair (real-provider real-DSH A/B (5 repeats/variant)): code-repair: Cairnline 5/5 vs vanilla 5/5; no success-rate gap; mean latency 11563ms vs 11127ms (1.04x); estimated cost 14563 vs 14212 micro-CNY (1.02x); tokensOut 1348 vs 1355 (0.99x); small sample (5 repeats/variant) — scaffold does not raise the model capability ceiling.
- cross-session memory (real-provider real-DSH A/B (5 repeats/variant, clean transcript isolation)): cross-session-memory: Cairnline 5/5 vs vanilla 0/5; Cairnline success-rate gap +100.0%; mean latency 18414ms vs 12500ms (1.47x); estimated cost 14661 vs 9360 micro-CNY (1.57x); tokensOut 1269 vs 660 (1.92x); vanilla has no bundled memory facility (honest UNAVAILABLE is not false completion).
- Cairnline is scaffolding/harness infrastructure: it does not raise the underlying model capability ceiling. On plain code repair the gap (if any) is reported above from the fresh run, not assumed.
- Parallel conflict, restart/resume, security policy and neural embedding in this summary are capability-only/deterministic evidence; vanilla has no equivalent. They validate Cairnline mechanisms but are not head-to-head wins. Real-provider task-level A/B for parallel-conflict and restart-resume lives in the separate stage-3 summary (evals/benchmarks/m4/stage3-summary.json).
- Long-context/compaction: Headless mock A/B: resident tools 24 vanilla vs 25 Cairnline (+1); schema tokens 5318→5064 (-254, -4.8%); skill catalog tokens 1150→396 (-65.6%) in seeded mock. Real long-context task A/B not yet run.

> Stage-2 clean pilot summary generated from fresh report files. Head-to-head real-provider A/B covers code-repair and cross-session-memory (5 repeats per variant each). Other categories are deterministic/component or mock evidence because vanilla DSH has no equivalent or real-provider task-level tests are not yet wired for them; they are not head-to-head superiority claims. costMicros are PriceTable estimates (official list price), not provider billing reconciliation.
