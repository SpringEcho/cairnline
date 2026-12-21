> [中文](0013-m2-gate-decisions-and-g3-baseline.md) | English

# ADR-0013: M2 Gate Criteria Confirmation (G1/G2 per Option A) and G3 Real A/B Baseline

- Status: Accepted
- Date: 2026-12-20
- Decision Maker: Project Owner (confirmed in this round of conversation)

## Decision 1: G1 Passes per Option A

G1 (progressive disclosure of the skill catalog) passes based on existing local evidence:

- Implementation: a prepended `agent/pre-step` listener compresses the model-visible text of `skill-catalog` messages into "name + 96-character short description" before the message enters the step; `source.entries`/digest and the built-in on-demand `skill` loader remain unchanged.
- Evidence: isolated DSH 0.3.0-rc.2 headless + 6 seeded skills with long Chinese/English descriptions (7 actually discovered including bundled); catalog 1150 → 396 estimated tokens (−65.6%); a mock tool call loading `data-pipeline` returns the body marker with `isError=false`.
- **Automatic top-k retrieval filtering is out of scope for this phase**; it is a future-version improvement (to avoid false filtering that drops skills). A model/query-driven retrieval layer may be added in the future, but it must not reduce the correctness of the current on-demand loading.

## Decision 2: G2 Passes per Option A; Exact Tokenizer Deferred to a Future Version (Option C)

G2 (exact tokenizer + ≤3% error) passes under the **mean absolute error criterion**:

- The default estimator remains the CJK-aware heuristic; M2 adds ADR-0012's `AdaptiveCalibration` (rolling median per `purpose|route`, window 40, minSamples 3, clamp 0.5–2.0, storing only numeric ratios).
- Strict online replay (`evals/reports/calibration-validation.json`, deepseek-official/deepseek-flash): conversation n=195 (192 evaluated) raw MAE 5.06% → **0.77%** after calibration; auto-review n=16 (13 evaluated) 11.91% → **1.92%**; mean ≤3% meets the target. The largest single outlier errors (9.33% / 3.53%) and session-title (insufficient samples) are recorded as known limitations and are not blockers.
- **Integrating a real model tokenizer (Option C) is not a requirement for this phase** and is listed as a future-version enhancement; if integrated in the future, calibration should be retained or re-validated.

## Decision 3: G3 Real A/B Baseline Executed (Using a Separate Official API Key)

Authorization: the project owner authorized using a separate official API key to execute G3, with no budget cap; the key was not written to the repository, reports, or logs, and the temporary key file was deleted after the run.

Execution method:

- DSH 0.3.0-rc.2 headless, isolated temporary `DSH_HOME`; `@deepseek-ai/dsh-experimental-auto-review` mounted via `--patch`, with parameters `--permission-mode auto --approval-policy never`; official DeepSeek provider, model `deepseek-official/deepseek-flash`.
- A local loopback logging proxy counted usage for each API request (without saving prompt/header/key) and forwarded to `https://api.deepseek.com/anthropic/v1/messages`.
- Two fixtures, each run once with vanilla DSH and once with Cairnline:

### Long-Session Fixture (with auto-review)

2,250,000-character ASCII reference corpus; the task requires the model to call `write` to write `g3-result.txt=G3_OK` and then reply `G3_DONE`. 3 API requests per variant (2 main conversation + 1 auto-review).

| Variant | exit | Result file | Resident tools | Estimated schema tokens | Total input tokens | Total output tokens | Max single-request input tokens | API requests |
|---|---:|---|---:|---:|---:|---:|---:|---:|
| vanilla | 0 | G3_OK | 24 | 5318 | 1,335,876 | 145 | 446,873 | 3 |
| Cairnline | 0 | G3_OK | 22 | 4360 | 1,333,779 | 170 | 445,862 | 3 |

- The long session meets "≥400k input tokens" (max single request ~446k).
- Main conversation requests are ~446k tokens, auto-review requests ~442k tokens; both sides successfully executed the `write` tool (`isError=false`) and wrote `G3_OK`.
- In this plain-text long session, Cairnline's prompt token difference vs. vanilla is −2,097 (−0.2%, mainly from 958 fewer estimated tool schema tokens); context volume is determined by the task itself and does not change substantially due to Cairnline—as expected, and it must not be marketed as a large cost reduction for long sessions.

### Large MCP Tool Catalog Fixture

A temporary stdio MCP server mounted via `@deepseek-ai/dsh-mcp-client`, exposing 80 read-only synthetic tools; the task likewise writes and then replies. 4 requests per variant (including title/review auxiliary calls).

| Variant | exit | Result file | Resident tools | Estimated schema tokens | Total input tokens | Total output tokens | Max single-request input tokens | API requests |
|---|---:|---|---:|---:|---:|---:|---:|---:|
| vanilla | 0 | G3_OK | 107 | 14,929 | 36,780 | 109 | 17,251 | 4 |
| Cairnline | 0 | G3_OK | 22 | 4,360 | 13,798 | 166 | 5,822 | 4 |

- Large MCP scenario: resident tools 107 → 22; estimated schema tokens −70.8%; total input tokens 36,780 → 13,798 (−62.5%); both sides completed the write and reply.

### G3 Metrics and Uncovered Items

- Completion rate: both fixtures and both variants completed (exit 0, `g3-result.txt=G3_OK`); false completions 0; manual intervention 0 (fully unattended).
- Token accounting: Cairnline ledger settled matches the proxy summary item by item (long session 1,333,779 / 170; MCP 13,798 / 166).
- **Not covered**: crash recovery rate (no crash was injected in this A/B), monetary cost (requires G4 real price list), dedicated safety-refusal cases (auto-review allowed ordinary in-project writes in all cases). Only 1 run per fixture per variant, synthetic corpus/synthetic MCP server—this is a reproducible baseline, not a statistical benchmark.
- Therefore G3 status is recorded as "**real baseline produced (primary evidence available), pending recovery rate/monetary cost/safety refusal before formal closure**", without claiming all metrics are complete.

## Consequences

- G1/G2 can be closed out from the M2 gate under Option A criteria; future-version items (exact tokenizer, automatic top-k retrieval) remain documented in ROADMAP/M2 and are not current blockers.
- G3 is upgraded from "mock instrumentation only" to real provider data; gaps are explicit (recovery rate, cost price list, safety refusal).
- G4 (real price list + `mission:<id>:total` parent account) is the main remaining M2 gate work.
- Redacted reports: `evals/reports/g3-real-ab.json`, `evals/reports/g3-real-ab.md`; the API key does not enter the repository/reports/logs.
