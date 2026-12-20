# Cairnline eval report — m2-tool-effects

- version: 0.1.0
- fixtures: 4 (passed 4, failed 0)
- duration: 11 ms

| Fixture | Baseline | Cairnline | Result |
|---|---|---|---|
| interceptor-intent-commit-replay — Interceptor records intent before next(), commits on success with result digest, refuses committed replay | tool calls invisible to effect ledger; retries duplicate side effects | intentBeforeNext=intent; committed=committed; resultDigest=sha256:4062edaf750…; replay=EFFECT_REPLAYED; nextCalls=1 | PASS |
| interceptor-failures-unknown — isError results and throws are recorded failed; unknown and unresolved non-idempotent intents are refused before next() | failed calls look like success; unknown side effects retried | isErrorRecorded=true; thrownSame=true; unknown=EFFECT_UNKNOWN; unresolved=EFFECT_UNRESOLVED; nextCallsAfterRefusals=0 | PASS |
| interceptor-nonmission-readonly-inactive — Interceptor skips unrelated sessions, read-only/default-none tools, and attempts that are no longer active | every tool call recorded blindly or inactive attempts accepted | nextCalls=3; effects=0; activeAfterSubmit=null; bindAfterSubmit=ATTEMPT_NOT_ACTIVE | PASS |
| dsh-adapter-session-bind-intercept — DshSubagentWorkerAdapter binds activation childId to active attempt; interceptor routes tool calls from that child session into the attempt effect ledger | child session id unknown to mission ledger; tool calls unattributed | childId=child-77; routedEffect=committed/write; rebind=true | PASS |
