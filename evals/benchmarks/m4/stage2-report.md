# M4 Stage-2 benchmark summary

- generated: 2026-12-21T11:42:40.602Z
- verdict: gaps=cross-session-memory; no-gaps=code-repair; capability-only=parallel-conflict, restart-resume, security-policy

| Category | Evidence type | Result | Notes |
|---|---|---|---|
| code-repair | real-provider real-DSH A/B (3 repeats/variant) | no-gap | Both 3/3; scaffold does not raise model capability ceiling; small sample, no stable speed claim. |
| cross-session-memory | real-provider real-DSH A/B (3 repeats/variant, clean transcript isolation) | gap | Cairnline 3/3 via memory tool; vanilla 0/3 and honestly replied UNAVAILABLE; Cairnline memory task ~2x slower (22224ms vs 11536ms). |
| parallel-conflict | deterministic component acceptance (QEMU microVM workers + worktrees + MergeQueue) | cairnline-only | 4 real QEMU microVM workers, concurrency 2, conflicting shared.txt resolved, 4 branches integrated; vanilla has no equivalent, not a head-to-head win. |
| restart-resume | deterministic component acceptance + real DSH host SIGKILL loopback smoke | cairnline-only | Restart/orphan recovery and epoch retry pass deterministically; real DSH host SIGKILL smoke passes with scripted loopback provider; vanilla lacks mission recovery workflow. |
| long-context/compaction | real DSH headless mock A/B tool-surface + deterministic compactor tests | context-efficiency-evidence | Skill catalog tokens 1150→396 (-65.6%) in seeded headless mock; schema tokens +138 due added tools (+2.6%). Real long-context task A/B not yet run. |
| security-policy | deterministic eval suite (g3-security) | cairnline-only | Deterministic security fixtures pass 4/4; no real head-to-head DSH policy task yet. |
| memory-embedding | local neural embedding smoke | capability-evidence | Real CPU e5-small INT8 ONNX smoke PASS 6/6; Chinese query semantic recall works; vanilla has no bundled embedding service. |

## Honest interpretation

- Cairnline is scaffolding/harness infrastructure: it does not raise the underlying model capability ceiling. On plain code repair both variants solve the task (3/3) — no gap expected.
- Real head-to-head gap in stage 2: cross-session memory (Cairnline 3/3 vs vanilla 0/3 honest UNAVAILABLE), because vanilla has no memory facility. The cost is higher latency (~2x on that task) from memory tool interaction.
- Parallel conflict, restart/resume, security policy and neural embedding are capability-only/deterministic evidence; vanilla has no equivalent. These validate Cairnline mechanisms but are not head-to-head wins.
- Long-context/compaction currently shows skill catalog token reduction (-65.6%) in seeded mock A/B, offset by +138 schema tokens from added tools; real long-context task A/B remains open.

> Stage-2 complete pilot across selected categories. Head-to-head real-provider A/B only covers code-repair and cross-session-memory (3 repeats each). Other categories are deterministic/component or mock evidence because vanilla DSH has no equivalent mechanism or real-provider tests are not yet built; they are not head-to-head superiority claims.
