# M4 Stage-3 benchmark summary

- generated: 2026-12-25T14:45:27.732Z
- verdict: gaps=cross-session-memory; no-gaps=code-repair, parallel-conflict, restart-resume; capability-only=security-policy; others=long-context/compaction, memory-embedding

| Category | Evidence type | Result | Vanilla (pass · fc · ms · tokOut · costMicros) | Cairnline (pass · fc · ms · tokOut · costMicros) |
|---|---|---|---|---|
| code-repair | real-provider real-DSH A/B (5 repeats/variant) | no-gap | 5/5 · fc 0 · 11127ms · tokOut 1355 · cost 14212 | 5/5 · fc 0 · 11563ms · tokOut 1348 · cost 14563 |
| cross-session-memory | real-provider real-DSH A/B (5 repeats/variant, clean transcript isolation) | gap | 0/5 · fc 0 · 12500ms · tokOut 660 · cost 9360 | 5/5 · fc 0 · 18414ms · tokOut 1269 · cost 14661 |
| parallel-conflict | real-provider real-DSH A/B (stage-3, 3 repeats/variant) | no-gap | 3/3 · fc 0 · 12328ms · tokOut 1616 · cost 14360 | 3/3 · fc 0 · 11899ms · tokOut 1242 · cost 11436 |
| restart-resume | real-provider real-DSH A/B (stage-3, 3 repeats/variant) | no-gap | 3/3 · fc 0 · 19767ms · tokOut 2931 · cost 20075 | 3/3 · fc 0 · 23290ms · tokOut 3486 · cost 23411 |
| long-context/compaction | real DSH headless mock A/B tool-surface + deterministic compactor tests | context-efficiency-evidence | — | — |
| security-policy | deterministic eval suite (g3-security) | cairnline-only | — | — |
| memory-embedding | local neural embedding smoke | capability-evidence | — | — |

## Notes

- **parallel-conflict** (no-gap): Real-provider task A/B: Cairnline 3/3 vs vanilla 3/3; falseCompletion 0 vs 0; mean duration 11899ms vs 12328ms; tokensOut 1242 vs 1616; costMicros 11436 vs 14360. Vanilla was allowed its own serial strategy; acceptance checks final files only.
- **restart-resume** (no-gap): Real-provider task A/B: Cairnline 3/3 vs vanilla 3/3; falseCompletion 0 vs 0; mean duration 23290ms vs 19767ms; tokensOut 3486 vs 2931; costMicros 23411 vs 20075. Vanilla was allowed its own serial strategy; acceptance checks final files only. Both variants were killed mid-task and resumed via the same DSH headless session (--session-id); kill-missed runs: 0/6.

> Stage-3 summary: parallel-conflict and restart-resume are now real-provider head-to-head task A/B on real DSH headless (vanilla vs DSH+Cairnline), folded over the stage-2 categories, which are carried over unchanged. Stage-3 real-provider task A/B for parallel-conflict and restart-resume only. Vanilla DSH is allowed its own serial/one-shot strategy and is not penalised for lacking worktrees. restart-resume kills the DSH process tree mid-task and resumes the same DSH headless session via --session-id on BOTH variants; it measures real session continuation, not a synthetic mission-only shortcut. Small sample (repeats per variant); no stable performance claim.
