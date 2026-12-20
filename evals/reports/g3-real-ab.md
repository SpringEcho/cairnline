# G3 real-provider A/B baseline — 2026-12-20

- provider: DeepSeek official API, model `deepseek-official/deepseek-flash`, auto-review enabled (`--permission-mode auto --approval-policy never`).
- auth: a separate official API key was supplied for this run only; it is not stored in this repository or any report/log.
- one run per variant per fixture; synthetic long corpus and synthetic MCP server; token totals captured by a local loopback logging proxy (prompt content and headers were not stored).

## Long-context fixture (2,250,000-char corpus, ~446k input tokens per main call)

| Variant | exit | result | resident tools | est schema tokens | total prompt tokens | total completion tokens | max request prompt tokens | API requests |
|---|---:|---|---:|---:|---:|---:|---:|---:|
| vanilla | 0 | G3_OK | 24 | 5318 | 1335876 | 145 | 446873 | 3 |
| Cairnline | 0 | G3_OK | 22 | 4360 | 1333779 | 170 | 445862 | 3 |

Delta: total prompt tokens -2097 (0.2%); schema tokens 18% reduction (5318 -> 4360). Both variants used the write tool successfully and produced g3-result.txt=G3_OK.
Request breakdown (prompt tokens): vanilla 446711, 442292, 446873; Cairnline 445670, 442247, 445862. Each run = 2 main calls + 1 auto-review call.

## Large MCP tool catalog fixture (80 synthetic read-only tools via @deepseek-ai/dsh-mcp-client)

| Variant | exit | result | resident tools | est schema tokens | total prompt tokens | total completion tokens | max request prompt tokens | API requests |
|---|---:|---|---:|---:|---:|---:|---:|---:|
| vanilla | 0 | G3_OK | 107 | 14929 | 36780 | 109 | 17251 | 4 |
| Cairnline | 0 | G3_OK | 22 | 4360 | 13798 | 166 | 5822 | 4 |

Delta: resident tools 107 -> 22; estimated schema tokens 14929 -> 4360 (70.8% reduction); total prompt tokens 36780 -> 13798 (62.5% reduction). Both variants produced g3-result.txt=G3_OK and used write successfully.

## Metrics and limits

- Completion: 2/2 fixtures for both variants; false completion 0/2; human interventions 0; unattended.
- Crash-recovery rate was not measured in this baseline; monetary cost requires a real price table (G4).
- Single run per variant per fixture; synthetic corpus/MCP server. This establishes a reproducible G3 real baseline, not a broad statistical benchmark.
- No prompt content, API key, or headers were written into reports; raw temp files were deleted after sanitized reports were produced.
