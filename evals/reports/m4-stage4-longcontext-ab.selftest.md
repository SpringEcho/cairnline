# M4 stage-4 long-context A/B self-test (offline, no real provider)

- generated: 2026-12-25T15:29:41.740Z
- result: PASS
- [PASS] task definition and prompt: user-level audit task, clean of Auto-Pilot trigger keywords
- [PASS] corpus generation is deterministic, carries the expected structure and is large enough for context pressure
- [PASS] corpus truth is internally consistent (escalation, totals, carry-over register values)
- [PASS] acceptance: fresh fixture fails (no out/audit.json) and setup is deterministic
- [PASS] acceptance: valid solution passes (external file check only)
- [PASS] acceptance: one wrong reading fails with precise detail
- [PASS] acceptance: wrong escalated list / missing field / invalid JSON / missing file fail
- [PASS] scoreRun: pass requires completed exit AND external acceptance; falseCompletion = completed but not accepted
- [PASS] usage extraction: main assistant/message usage and compaction/summary summarizer usage are BOTH counted
- [PASS] compactionStats tolerates missing usage and counts summary-error / end error / prune events
- [PASS] aggregation computes pass/falseCompletion/duration/tokens/cost/compaction per task and variant
- [PASS] compaction policy: identical patch for both variants, verified by dump, threshold below DSH default
- [PASS] credential check is fail-closed when DEEPSEEK_API_KEY is absent (env only)
- [PASS] retry classifier: only transport/timeout failures are transient, never a completed bad answer

> Offline self-test only: verifies task definition, seeded corpus generation, external file-only acceptance, pure scoring/usage/compaction/aggregation, compaction policy overlay verification and fail-closed behavior. Contains NO real-provider measurements and must never be used as benchmark data.
