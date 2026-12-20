# Changelog

All notable changes to this project are documented here. Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versioning follows [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added
- **M2 G3/G4 closure (ADR-0015)**: G3 residual metrics — `evals/suites/g3-recovery.mjs` (3/3, recovery rate 100% for ledger/session/mission crash consistency: orphan reservation restored/released/retried, settled usage idempotent across restart, mission+aux orphan rollup re-enforced) and `evals/suites/g3-security.mjs` (4/4: SSRF metadata, loopback/file/DNS-private, explicit deny rule + allow control, ask not auto-allowed); reports `g3-recovery.{json,md}` and `g3-security.{json,md}`. G4 runtime integration — `BudgetLedger.reparentAccount` with audited `account.reparented` event; `MissionBudgetCoordinator` persists session→mission bindings in `missions.json`; `cairnline_mission` tool (`create`/`bind`/`limits`/`status`, own core tool); `llm/stream` auto-resolves bindings and reparents existing sessions under `mission:<id>:total`, aux rolls up; `cairnline_budget` shows mission summary; persisted binding survives plugin reload. Tests 48/48. ADR-0015 and docs updated; G1–G4 passed within documented scopes; G3 recovery covers ledger/session/mission state, not a full task engine; next body of work is Mission Runtime.
- **M2 G4a official pricing + G3 cost report, and G4b mission parent seam (ADR-0014)**: default `budget.prices` now ships DeepSeek official CNY prices per 1M tokens for `deepseek-official/deepseek-flash` and `deepseek-official/deepseek-v4-pro` with peak/off-peak schedule (Beijing Mon-Fri 09:00–12:00 & 14:00–18:00 peak; weekends/other hours off-peak; `budget.pricing.holidays` configurable) and cache-hit/miss/output fields; `PriceTable` supports scheduled or legacy flat routes and returns currency/schedule; `costMicros` is micro-CNY under the default table (budget tool prints currency). `scripts/cost-report.mjs` → `evals/reports/g3-cost.{json,md}`: formal G3 list-price cost **¥1.139038 CNY** (longContext ¥0.566129 vanilla / ¥0.566139 Cairnline; mcpCatalog ¥0.003598 / ¥0.003172, offPeak Sunday). New `src/budget/mission.js` helpers (`missionAccountId`, `openMissionAccount`, `openMissionChild`, `openSessionUnderMission`) + plugin `options.missionId` place `session:<id>` under `mission:<id>:total`; execution/evaluation/aux roll up and mission limits enforce via ancestor checks in `enforce` mode. `wallMs` explicitly stays display-only. Tests 46/46 (pricing schedule boundaries/weekend/holiday/v4-pro, mission overflow & aux rollup, plugin missionId account graph). G3 still awaits recovery-rate and dedicated security-denial cases; G4 formally closes when Mission Runtime passes missionId for execution/evaluation accounts.
- **M2 gate decisions + G3 real-provider A/B baseline (ADR-0013)**: owner accepted G1 and G2 under interpretation A (G1: compact catalog + verified on-demand loading; auto top-k retrieval deferred to a future version. G2: mean absolute error <=3% via adaptive calibration; exact tokenizer adapter deferred to a future version). Real G3 run with a separately supplied official API key (not stored in repo/reports/logs; temp key deleted), auto-review enabled in isolated headless `DSH_HOME` with a loopback usage-logging proxy: long-context fixture (2.25M chars; max request 446,873 vanilla / 445,862 Cairnline prompt tokens; both write g3-result.txt=G3_OK, 3 API calls each; total prompt 1,335,876 / 1,333,779); large MCP fixture (80 synthetic readable tools via dsh-mcp-client: resident tools 107 -> 22, estimated schema tokens 14,929 -> 4,360, total prompt 36,780 -> 13,798, both G3_OK). Completion 2/2 each, false completion 0, interventions 0; recovery rate, monetary cost and dedicated security-denial cases remain before G3 formally closes. Sanitized reports `evals/reports/g3-real-ab.{json,md}`; docs/m2-gates and ADR-0013 updated.
- **M2 gate G2 — adaptive token calibration (ADR-0012)**: `src/context/calibration.js` (`AdaptiveCalibration`) keeps a rolling window (40) of provider `actual/raw-estimate` ratios per `purpose|route`, applies the median (minSamples 3, clamp 0.5–2.0) to pre-call prompt estimates before reservation, and persists only numeric ratios at `$DSH_HOME/cairnline/token-calibration.json`. `scripts/validate-calibration.mjs` performs strict online replay on a ledger; snapshot `evals/reports/calibration-validation.json`: conversation n=195 (evaluated 192) raw MAE 5.06% → calibrated 0.77% (max 9.33% outlier); auto-review n=16 (evaluated 13) 11.91% → 1.92% (max 3.53%); session-title n=1 insufficient. Mean-error target met for conversation/auto-review; max-per-call target and exact tokenizer remain open for G2 review. Tests 42/42.
- **M2 gate G1 — skill catalog compaction wired into real DSH path**: `src/context/skill-catalog.js` renders compact catalog text (names + short descriptions) and `src/index.js` registers a prepended `agent/pre-step` listener that rewrites newly published `skill-catalog` messages; `source.entries`/digest and the built-in on-demand `skill` loader stay unchanged. Config `context.compactSkillCatalog` (default true) and `skillCatalogMaxDescriptionLength` (default 96). Isolated DSH 0.3.0-rc.2 headless run with 6 seeded bilingual long-description skills (7 discovered incl. bundled): catalog **1150 → 396** estimated tokens (−65.6%); on-demand load of `data-pipeline` returned its unique body marker with `isError=false`. `scripts/ab-smoke.mjs` now seeds skills and reports catalog metrics; `docs/m2-gates.md` G1 marked local candidate pass pending review of the "top-k" wording.
- M2 gate instrumentation (no runtime plugin code changed): `scripts/estimate-error.mjs` aggregates estimate-vs-provider-usage error from a ledger JSONL (read-only, aggregate only); `scripts/ab-smoke.mjs` runs an isolated throwaway-DSH_HOME mock-LLM A/B smoke (vanilla DSH vs Cairnline) and writes `evals/reports/ab-mock.{json,md}`; `evals/suites/m2-gates.mjs` adds 4 deterministic gate regressions (incident traffic replay, aux 20% sub-limit, parent total cap against alternating spend, audited manual recovery); `docs/m2-gates.md` tracks gate status and evidence; npm scripts `eval:m2`, `measure:error`, `ab:mock`.
- First gate evidence recorded: estimator error report `evals/reports/estimator-error.json` (route `deepseek-official/deepseek-flash`: conversation +4.99% agg / 5.16% mean abs; auto-review +13.51% / 13.56%; target ≤3% **not met**); mock A/B report `evals/reports/ab-mock.md` (vanilla 24 tools / 5318 est schema tokens vs Cairnline 22 tools / 4360, −2 tools, −18.0% est tokens; clearly labeled mock short task, not G3 baseline); `evals/reports/m2-gates.md` 4/4 pass. No gate is claimed passed.

### Changed
- **Budget enforcement is now opt-in (ADR-0011)**: default `budget.mode: advisory` records/settles every LLM call and reports limits/pressure, but never blocks the stream. `budget.mode: enforce` restores hard caps with the ADR-0009 parent+aux rollup. `BudgetLedger.reserve(..., { enforce: false })` skips limit checks while still writing `budget.reserved`; `cairnline_budget` prints the active mode and marks advisory limits as informational. Session 916cc06c (58.8% of old 100M) is no longer at risk of budget lockout after the plugin adopts this code; ledger history and stored limits are not rewritten. Tests: 40/40 (advisory over-limit reservation allowed, enforce-mode denial retained).

- **M1 scope closed (docs/governance only; no runtime change)**: [ADR-0010](docs/adr/0010-m1-closure-and-m2-gates.md) closes M1 as **M1.1 usable (`0.1.1-alpha.0`) — partial scope** and formally moves the unmet original M1 exit items (skill-catalog wiring, exact tokenizer/≤3% error acceptance, real vanilla-DSH A/B baseline incl. ≥400k-token auto-review session, cost ledger + mission-total parent) to **M2 mandatory gates**. DESIGN §14/§19, README/README.zh, ROADMAP and DETAIL now say "closed as M1.1 usable" while keeping G1–G8 unclaimed; M2 cannot close until ADR-0010 gates have reproducible evidence. Version unchanged (`0.1.1-alpha.0`); no plugin code, profile or process touched.

## [0.1.1-alpha.0] - 2026-12-20

M1.1 hardening after the live hot-reload lockout incident (evidence: `docs/incidents/2026-12-20-cairnline-live-lockout-and-repair.md`; decision record: ADR-0009).

### Added
- `scripts/budget-admin.mjs`: human-only recovery CLI to inspect accounts, raise limits or change them explicitly; writes audited `budget.limit_changed` events. Stop/unload Cairnline before use, then reload. Works with the M1.1 subtree rollup (`status` for a session shows the total including aux).
- Auxiliary model calls (`auto-review`, `session-title`, …) use a `<session>:aux` **child** account (`budget.auxiliaryPurposes`). M1.1 makes the parent `session:<id>` the total envelope for own + auxiliary spend: `BudgetLedger` checks every ancestor against the whole subtree, `status(parent)` returns rolled-up `settled`/`reserved`/`remaining` plus `ownSettled`/`ownReserved`/`childAccountIds`. Aux child sub-limit defaults to `budget.auxiliaryShare = 0.2` (20% per bucket) with optional per-bucket overrides via `budget.auxiliaryLimit`. Historical aux accounts without `parentId` infer the parent from the `:aux` suffix; ledger history is not rewritten.
- `cairnline_budget` status now prints the session total (own + auxiliary), direct conversation spend (`own tokensIn`), and the auxiliary child summary when the child exists.
- ADR-0009 records the M1.1 budget emergency limits, rollup semantics, the manual recovery policy and corrected capability claims (M1 is partial).
- `scripts/restart-dsh.ps1` and `scripts/register-scheduled-restart.ps1`: ASCII/CRLF-checked optional restart helpers. No recurring scheduled restart task is left registered.

### Fixed
- **Progressive tool disclosure no longer strips built-in tools after a live hot reload** (incident 2026-12-20: 115 → 4 tools). The per-agent restriction is now a fail-open deny-list built from the cumulative union of host and agent-scoped catalogs, refreshed on `tools/change`; core tools stay resident and late-registered tools are hidden only once observed.
- **Budget lockout hardening**: emergency defaults `tokensIn`/`tokensOut` raised from 5M/1M to 100M/2M (per session total; benchmarked values remain M2 work); `tools/pre-execute` no longer denies tools when tokens are exhausted (only `llm/stream` reserves/enforces spend); denial errors point to `scripts/budget-admin.mjs`. Existing accounts keep their stored limits until explicitly raised. The earlier fix's independent 100M aux envelope is superseded by the child rollup above.
- `cua_run_code` added to the default core tools.
- CI test step now runs `node --test` with default discovery. Passing the `tests` directory as a positional argument fails on Node 24.24.0 (it is treated as one test entry); the same applies to the local `npm test` / `npm run verify` scripts. CI actions bumped to v5 (Node 24) to remove the Node 20 deprecation warnings.
- Documentation synchronized with reality: README/README.zh/ROADMAP/DETAIL/DESIGN addendum mark M1 as **partial** (`0.1.1-alpha.0`), describe token accounting as CJK-aware estimation + adapters (not exact tokenizer), state that costMicros is nominal without configured prices, wallMs is advisory in M1.1, skill-catalog compaction is library-only, and the deterministic eval fixtures are not a vanilla-DSH A/B benchmark.

### Verified (local, before commit)
- 39 unit/integration tests pass (`node --test`); 11/11 deterministic eval fixtures pass.
- Live web profile after the 00:23:52 restart: new DSH process alive on 127.0.0.1:3080; ledger actively recording main and aux accounts; `pwsh` tool available again.

## [0.1.0-alpha.0] - 2026-12-19

First installable bundle: `@cairnline/bundle` (single package, zero runtime dependencies, Node >= 24.22.3). M1 quick-win scope.

### Added
- **Store** (`src/core/`): `JsonlLog` append-only JSONL event log with fsync-before-ack, crash-tail tolerance and corrupt-middle detection; `SqliteProjection` WAL projection rebuildable from the log.
- **Budget ledger** (`src/budget/`): reserve → settle/release, direct charges, hard caps that fail closed, soft thresholds, wall-clock accounting, per-route price table in micro-USD, `splitLimits()` execution/evaluation helper, full replay from JSONL; plugin reserves on every `llm/stream` and settles against provider usage (or the reserved envelope, marked `estimated`, when no usage is reported).
- **Context accounting** (`src/context/tokenizer.js`): CJK-aware built-in estimator, message/content/tool-schema estimation, per-route tokenizer adapters, usage calibrator; `cairnline_budget` tool.
- **Progressive tool disclosure** (`src/context/tool-catalog.js`, `src/runtime/dsh-tool-exposure.js`): core tool set per agent via DSH scoped `tools.restrict`; `cairnline_tool_search` and `cairnline_tool_activate` meta-tools; re-applies by disposing the previous restriction.
- **Policy & approvals** (`src/policy/`): declarative rules (`tool`, `equals`, `oneOf`, `contains`, `regex`), `PolicyEngine`, persistent `GrantStore` with TTL/uses/revocation, approval memory wired from `approval/asked` → `approval/decided` `allowed-once` to exact-arg session grants; deny rules are not grantable.
- **SSRF guard** (`src/policy/ssrf.js`): static classification for private/loopback/link-local/metadata/reserved IPv4 & IPv6 (incl. numeric/octal/hex IPv4 normalized by URL, IPv4-mapped, NAT64, 6to4, Teredo), local/internal hostnames, non-HTTP(S) protocols; optional DNS resolution of every address. Redirect hops are not yet re-validated.
- **Skill catalog helpers** (`src/context/skills.js`): compact descriptions, query ranking, compact index rendering. Library-only in M1 — not yet wired into DSH's skill catalog.
- **Eval harness** (`src/eval/harness.js`, `evals/suites/m1-core.mjs`, `scripts/eval.mjs`): 11 deterministic fixtures with naive-baseline vs Cairnline columns; reports at `evals/reports/m1-core.{json,md}`.
- **DSH bundle** (`package.json`, `cordis.patch.yml`, `locale/*.json`, `icon.svg`, `docs/DETAIL.md`): installable bundle with localized display metadata.
- **Tests** (`tests/`): 32 node:test cases covering store, budget, context, policy and plugin wiring; `scripts/check.mjs` syntax/manifest checks.

### Verified
- 32/32 unit+integration tests pass; 11/11 eval fixtures pass.
- Isolated DSH 0.3.0-rc.2 headless profile with a loopback mock LLM: run completed, ledger recorded reservations/settlements, request header showed progressive tool set 22 tools (4360 est. schema tokens) vs 27 tools (5583) with progressive disclosure off.

### Known limits
- Skill catalog compaction is library-only (DSH 0.3.0-rc.2 has no swap seam for the built-in skill catalog).
- Budget accounts are per session; mission/evaluator sub-accounts are helpers only until M2.
- No real-agent trajectory benchmark yet; eval reports are deterministic core fixtures.

## [M0] - 2026-12-19

Design freeze; no runtime code.

### Added
- `docs/DESIGN.md` Frozen v1.0: goals, architecture, data model, component design, flows, integration contract with DSH, threat model, distribution and milestones (§17 resolved with M0 decisions).
- ADR-0001 … ADR-0008 and ADR process (`docs/adr/`).
- Project named **Cairnline** after availability checks: `dsh-marathon` is taken by another maintainer on npm; `cairnline`, `dsh-cairnline`, `cairnline-harness` are unclaimed; `github.com/SpringEcho/cairnline` created public under MIT.
- Governance documents: `README.md`, `README.zh.md`, `CONTRIBUTING.md`, `SECURITY.md`, `GOVERNANCE.md`, `CODE_OF_CONDUCT.md`, `ROADMAP.md`, `docs/compatibility.md`.
- Repository hygiene: `.gitignore`, `.gitattributes`, issue templates, PR template.

### Decisions
- Storage: JSONL event log as source of truth + SQLite derived projection.
- Embeddings: bundled local small multilingual model by default + external API adapters.
- Isolation: container backend mandatory at M3; strong isolation assets ship inside the installed folder.
- Evaluator: separate model by default (manual unified mode allowed); mission budget split into execution (85%) and evaluation (15%) sub-accounts.
- Workers: first-class non-DSH agent backends via `WorkerAdapter`.
- Workflow engine: minimal self-owned durable state machine.
- Capabilities: declared manifest and strict attenuation.
