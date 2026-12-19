# Changelog

All notable changes to this project are documented here. Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versioning follows [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added
- Nothing yet — M2 implementation work starts after M1.

### Fixed
- CI test step now runs `node --test` with default discovery. Passing the `tests` directory as a positional argument fails on Node 24.24.0 (it is treated as one test entry); the same applies to the local `npm test` / `npm run verify` scripts. CI actions bumped to v5 (Node 24) to remove the Node 20 deprecation warnings.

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
