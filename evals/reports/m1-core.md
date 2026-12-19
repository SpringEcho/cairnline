# Cairnline eval report — m1-core

- version: 0.1.0
- fixtures: 11 (passed 11, failed 0)
- duration: 100 ms

| Fixture | Baseline | Cairnline | Result |
|---|---|---|---|
| budget-hard-cap — Hard cap refuses overspending | allow both reservations (110 tokens, over cap) | first ok, second denied, reserved 80/100 | PASS |
| budget-settle-release — Settlement releases the unused reservation | reservation of 600 stays held or counts as spend | settled 120, reserved 0, remaining 880 | PASS |
| budget-cost — Provider usage priced per route (micro-USD) | unpriced (0) | $1.80 (1800000 micro-USD) | PASS |
| eval-subaccounts — Mission total splits into protected execution/evaluation accounts | single shared pool; evaluation can be starved | execution 850/85/8, evaluation 150/15/2 | PASS |
| token-cjk — CJK text is not underestimated by chars/4 | chars/4 = 30 | cjk-aware = 117 (117 CJK chars) | PASS |
| token-tools — Tool schemas are counted in request estimates | estimates messages only | prompt 37 = sys 0 + msg 6 + tools 31 | PASS |
| tool-disclosure — Progressive tool disclosure exposes relevant hidden tools | 6 tools resident | 3 tools exposed: read, pwsh, kinocut_render | PASS |
| policy-ssrf — SSRF guard blocks private targets and allows public URLs | allow-all fetch provider | 13/13 private targets blocked, 3/3 public allowed | PASS |
| approval-memory — Remembered approval is scoped, consumed and expires | asks every time (or allows forever) | ask → allow → allow → ask; different args: ask | PASS |
| store-replay — JSONL remains the source of truth; SQLite projection rebuilds | projection only sees 0 | rebuilt 4 events from log, lastSeq 4 | PASS |
| skill-compact — Compact skill catalog cuts catalog bytes | 6761 bytes full catalog | 2671 bytes compact catalog | PASS |
