# Cairnline eval report — m3-cli-adapter

- version: 0.1.0
- fixtures: 4 (passed 4, failed 0)
- duration: 895 ms

| Fixture | Baseline | Cairnline | Result |
|---|---|---|---|
| cli-adapter-json-envelope — CLI adapter passes task/attempt/handoff via CAIRNLINE_INPUT env and parses JSON output/handoff/checkpoint | only in-process function/DSH workers exist | output={"seenTask":"t1","missionId":"m1","epoch":2,"handoff":"prev","worker":"cli-1"}; handoff={"summary":"from cli"}; exit=0 | PASS |
| cli-adapter-plain-and-empty — Plain-text stdout becomes output; empty stdout becomes null | non-JSON CLI output rejected | plain="plain result"; emptyOutput=null | PASS |
| cli-adapter-exit-classification — Non-zero exit rejects CLI_EXIT_NONZERO as transient by default and permanent when configured | exit codes cannot be mapped to retryable/permanent or missing command not validated | transient=true; permanentByOption=true; missingCommandRejected=true | PASS |
| cli-adapter-timeout — Timed-out CLI process is killed and rejected as transient CLI_TIMEOUT | hung external worker blocks a pipeline indefinitely | code=CLI_TIMEOUT; elapsedMs=93 | PASS |
