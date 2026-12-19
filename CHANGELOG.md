# Changelog

All notable changes to this project are documented here. Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versioning follows [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added
- Nothing yet — M1 implementation work starts after M0.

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
