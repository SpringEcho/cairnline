> [中文](0035-cli-worker-adapter.md) | English

# ADR-0035: CliWorkerAdapter non-DSH external CLI worker (M3 fourth slice)

- Status: Accepted; Date: 2026-12-20; Milestone: M3 `0.3.0-alpha.0` in progress

## Implementation (`src/mission/cli-adapter.js`, exported from `src/index.js`)

- `new CliWorkerAdapter({id='cli-worker', command, args=[], cwd?, env?, timeoutMs=60000, inputEnv='CAIRNLINE_INPUT', permanentOnNonZero=false})`; throws TypeError if command is missing; `run(input)` implements the same `worker.run` interface as FunctionWorkerAdapter and can be passed directly to `MissionDriver.runUntilIdle`/`runParallel`.
- Each call spawns an external process (stdio pipe, windowsHide): input JSON `{missionId,task,attempt,handoff}` is passed both via stdin and via the `CAIRNLINE_INPUT` environment variable; additionally `CAIRNLINE_WORKER_ID=id` and custom env are attached.
- stdout parsing:
  - If it is a JSON object containing any of the output/handoff/checkpoint keys → return it as a result envelope `{output,handoff,checkpoint,raw:{stdout,stderr,exitCode}}`;
  - Otherwise, a JSON value or plain text is used as `output`; empty stdout → `output:null`, handoff/checkpoint null.
- Failures: non-zero exit rejects with `CLI_EXIT_NONZERO` (with exitCode/signal/stderr, default classification='transient'; permanent when `permanentOnNonZero:true`); timeout sends `SIGKILL` and rejects with `CLI_TIMEOUT` (transient); spawn error classification='permanent'. Works with MissionDriver's retryable/permanent semantics and epoch retries.

## Evidence

- `tests/cli-adapter.test.js` 4/4: JSON envelope passes task/attempt/handoff/env and output/handoff/checkpoint; plain text/empty output; non-zero exit transient/permanent configurable + missing command rejected; timeout kills hanging process (~93ms) and reports CLI_TIMEOUT.
- `evals/suites/m3-cli-adapter.mjs` → `evals/reports/m3-cli-adapter.{json,md}` 4/4; full repository tests 121/121.

## Not implemented

- ACP/HTTP/container worker adapters, credential proxy/approval passthrough/capability declaration and cross-Attempt continuity; CLI argument input delivery (currently env+stdin); stderr large-output cap/streaming progress; container backend (M3 required), local small-model embedding + external API, multi-process queue/task board locking.
