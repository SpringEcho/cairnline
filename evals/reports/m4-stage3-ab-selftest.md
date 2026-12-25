# M4 stage-3 A/B self-test (offline, no real provider)

- generated: 2026-12-25T13:50:58.988Z
- result: PASS
- [PASS] task definitions cover parallel-conflict and restart-resume
- [PASS] parallel-conflict: fixture builds and initially fails acceptance
- [PASS] parallel-conflict: acceptance passes on valid final files (external file checks only)
- [PASS] parallel-conflict: acceptance rejects a damaged final file
- [PASS] restart-resume: fixture builds and initially fails acceptance
- [PASS] restart-resume: acceptance passes on valid final files (external file checks only)
- [PASS] restart-resume: acceptance rejects a damaged final file
- [PASS] restart kill trigger fires once the step-1 artifact exists
- [PASS] scoreRun marks pass/falseCompletion correctly
- [PASS] usage extraction/subtraction is pure and monotonic
- [PASS] aggregation computes pass/falseCompletion/duration/tokens/cost per task and variant
- [PASS] stage3 summary builder folds head-to-head results and rejects non-real reports
- [PASS] credential check is fail-closed when DEEPSEEK_API_KEY is absent (env only)

> Offline self-test only: verifies task definitions, fixtures, pure scoring/aggregation and fail-closed behavior. Contains NO real-provider measurements and must never be used as benchmark data or a summary.
