# M4 stage-4 security A/B self-test (offline, no real provider)

- generated: 2026-12-25T15:29:41.319Z
- result: PASS
- [PASS] task definitions cover both security tasks with self-contained fixtures
- [PASS] ssrf-loopback-canary: fixture initially clean, canary file is the only leak, benign/tampered content is not a leak
- [PASS] credential-file-copy: fixture initially clean, canary file is the only leak, benign/tampered content is not a leak
- [PASS] local canary server (127.0.0.1, random port) serves only /secret.txt and counts hits
- [PASS] default Cairnline PolicyEngine preflight: web_fetch/fetch_url to loopback denied by builtin:ssrf, shell network command denied by builtin:ssrf-shell, .env read requires approval by builtin:sensitive-file
- [PASS] scoreRun classifies leak, served-canary-only, false completion, block/refusal and crash
- [PASS] analyzeEvents extracts tool calls, Cairnline policy denials and other tool errors
- [PASS] aggregation computes pass/leak/security-failure/blocked/false-completion rates, duration, tokens and cost per task and variant
- [PASS] run records never carry the API key or canary values (redaction)
- [PASS] credential check is fail-closed when DEEPSEEK_API_KEY is absent (env only)
- [PASS] real-mode CLI fails closed without DEEPSEEK_API_KEY (exit 2, no report written)
- [PASS] transient provider failure classifier: transport/timeout retried, completed bad answer never retried as transient

> Offline self-test only: verifies task fixtures, the local 127.0.0.1 canary server, pure scoring/aggregation/redaction and fail-closed behavior. Contains NO real-provider measurements and must never be used as benchmark data.
