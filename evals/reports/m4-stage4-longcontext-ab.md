# M4 stage-4 long-context / compaction real-provider task A/B（pilot）

- generated: 2026-12-25T14:17:09.718Z
- kind: `m4-stage4-longcontext-ab`; realProvider: true; pilot: true
- DSH 0.3.0-rc.2; Node v26.15.0; provider DeepSeek chat (https://api.deepseek.com/anthropic) → deepseek-flash (DSH default); 3 repeat(s) per variant; timeout 420000 ms; max attempts 2
- task: `audit-consolidation` — 32 free-text site notes (~10298 tokens of notes, 10902 tokens whole corpus, sha256 `85d43e1ecdba272b…`), 3 carry-over notes; deliverable `out/audit.json`, external file-only acceptance
- compaction policy (identical on BOTH variants): DSH `compaction-basic`, thresholdRatio=0.012, headroomTokens=0, retainTokens=2500, maxTokens=2000 → trigger ≈ 12582 tokens (DSH default ≈ 838,860 tokens, not reached here)
- compaction observed in session events: **YES** — DSH compaction/* events observed (real DSH auto-compaction / tool-result pruning); see per-run compaction counts
- total estimated cost: 568586 micro-CNY (≈ ¥0.5686)

## 每任务 × 变体聚合

| Task | Variant | Passed / runs | Success rate | False completion rate | Mean duration ms | Tokens in (uncached) | Tokens out | Cache read | Cache write | Total input | Usage requests | Tool calls | Cost (micro-CNY) | Cost (CNY) | Mean cost / run (micro-CNY) |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| audit-consolidation | vanilla | 3/3 | 1 | 0 | 64827 | 124455 | 37512 | 755968 | 0 | 880423 | 82 | 149 | 289623 | 0.2896 | 96541 |
| audit-consolidation | cairnline | 3/3 | 1 | 0 | 71203 | 103045 | 41630 | 469888 | 0 | 572933 | 51 | 133 | 278963 | 0.2790 | 92988 |

## Compaction 观测（DSH `compaction/*` 会话事件）

| Task | Variant | Runs with compaction | Total starts | Total summary events (real LLM summaries) | Runs with failed compaction attempt | Compaction error events | Tool-result prunes | Shadowed tokens (sum) | Summarizer tokens in (uncached) | Summarizer tokens out | Summarizer cache read |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| audit-consolidation | vanilla | 3/3 | 23 | 19 | 3 | 4 | 0 | 64650 | 5401 | 23627 | 187648 |
| audit-consolidation | cairnline | 3/3 | 22 | 15 | 2 | 7 | 0 | 64318 | 4949 | 23238 | 161920 |

Compaction error messages observed (DSH `compaction/end` `error`, e.g. a summary that is not smaller than the shadowed span is discarded as a no-op attempt):
- summary is not smaller than the shadowed content (1019 estimated framed tokens >= 968)
- summary is not smaller than the shadowed content (1016 estimated framed tokens >= 968)
- summary is not smaller than the shadowed content (769 estimated framed tokens >= 697)
- summarization truncated at the token cap (incomplete checkpoint)
- summary is not smaller than the shadowed content (1438 estimated framed tokens >= 1432)

## 每次 run

| Variant | Repeat | Verdict | Exit | Duration ms | Tokens in | Tokens out | Cache read | Cost (micro-CNY) | Usage requests | Compaction summaries | Compaction errors | Prunes | First request tokens | Peak request tokens | Readings correct | Escalated OK | Total OK | Retries |
|---|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---|---:|---:|
| vanilla | 1 | pass | 0 | 47729 | 31008 | 7915 | 147456 | 65617 | 16 | 4 | 2 | 0 | 6824 | 13307 | 32/32 | yes | yes | 0 |
| vanilla | 2 | pass | 0 | 58872 | 38780 | 12340 | 261632 | 93373 | 28 | 6 | 1 | 0 | 6824 | 12997 | 32/32 | yes | yes | 0 |
| vanilla | 3 | pass | 0 | 87881 | 54667 | 17257 | 346880 | 130633 | 38 | 9 | 1 | 0 | 6824 | 12993 | 32/32 | yes | yes | 0 |
| cairnline | 1 | pass | 0 | 60770 | 37314 | 15147 | 142464 | 100751 | 17 | 6 | 0 | 0 | 6657 | 12551 | 32/32 | yes | yes | 0 |
| cairnline | 2 | pass | 0 | 75105 | 33271 | 14968 | 176128 | 96666 | 19 | 5 | 2 | 0 | 6657 | 13918 | 32/32 | yes | yes | 0 |
| cairnline | 3 | pass | 0 | 77734 | 32460 | 11515 | 151296 | 81546 | 15 | 4 | 5 | 0 | 6657 | 18314 | 32/32 | yes | yes | 0 |

## Caveat

> Long-context / compaction real-provider task-level pilot: small sample (3 run(s) per variant, one model deepseek-flash, one day), no statistical-significance or stable-performance claim. Both sides are real DSH headless profiles with the SAME real deepseek compaction-basic auto-compaction, deliberately configured with identical lowered thresholds (thresholdRatio=0.012, headroomTokens=0, retainTokens=2500, maxTokens=2000; resolved trigger ~12582 tokens) so that real DSH compaction can fire at low cost; the DSH default trigger on a 1Mi window is ~838,860 tokens and would not fire here. This is NOT "Cairnline compaction vs no compaction". DSH compaction/* session events (real LLM summarization and/or tool-result pruning) were observed; per-run counts are recorded above. A compaction/summary event carries the summarizer's own usage, which is included in tokensIn/Out/cacheRead/cacheWrite, usageRequests and costMicros. Task pressure: 32 free-text notes, ~10298 tokens of notes (10902 tokens whole corpus); the agent chooses how much of it to load into context. External acceptance reads only out/audit.json on disk; model self-reports are never trusted. Cairnline default config (preset=lean) does NOT expose cairnline_compact to the model and its structured-compactor is not wired into DSH's auto-compaction, so on the Cairnline side compaction is DSH's own compaction-basic as well; any difference comes from the default bundle surface (tool/skill catalog, memory tool, budget ledger, policy). costMicros is an official-PriceTable estimate from session-event usage (cache-read priced, session-title auxiliary call excluded) and is not reconciled with the provider bill.
