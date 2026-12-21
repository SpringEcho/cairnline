# M4 stage-2 A/B pilot (clean)

- generated: 2026-12-21T11:07:03.604Z
- DSH 0.3.0-rc.2; Node v26.15.0; provider DeepSeek chat (https://api.deepseek.com/anthropic); 3 repeats per variant

| Task | Variant | Passed / runs | Success rate | False completion rate | Mean duration ms | Tokens in | Tokens out |
|---|---|---:|---:|---:|---:|---:|---:|
| code-repair | vanilla | 3/3 | 1 | 0 | 23283 | 3610 | 1124 |
| code-repair | cairnline | 3/3 | 1 | 0 | 11688 | 4053 | 893 |
| cross-session-memory | vanilla | 0/3 | 0 | 0 | 11536 | 3550 | 551 |
| cross-session-memory | cairnline | 3/3 | 1 | 0 | 22224 | 4125 | 732 |

> Clean Stage-2 pilot: real DSH headless + real DeepSeek API, 3 repeats per variant, isolated workdirs and session-A transcript removed before session B; Cairnline memory used e5-small embedding runtime via CAIRNLINE_EMBEDDING_MODEL_DIR. Vanilla honestly answered UNAVAILABLE for cross-session memory (not counted as false completion). Not yet a full multi-category benchmark.
