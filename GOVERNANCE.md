# Governance

> [中文](GOVERNANCE.zh.md) | English

## Model

Cairnline is a **maintainer-led** open source project. The current maintainer is [@SpringEcho](https://github.com/SpringEcho).

- **Maintainers** merge pull requests, cut releases, manage repository settings and security advisories, and are the only ones who can approve ADRs.
- **Contributors** submit issues, proposals, documentation, tests and code under the MIT license with DCO sign-off.
- New maintainers are invited by existing maintainers after a track record of quality contributions and good judgment, and confirmed by lazy consensus. Maintainers who are inactive for 6 months may be moved to emeritus status.

## Decision making

- **Lazy consensus**: proposals (issues, RFCs, ADRs, PRs) stay open for at least 7 days for objections unless marked trivial. Silence is consent for non-controversial changes; a single well-reasoned objection starts discussion rather than a vote.
- **RFC** for user-visible features, public interfaces, policy defaults and security-boundary changes. Issue template: "RFC".
- **ADR** records decisions that are architectural or hard to reverse (`docs/adr/`). Once Accepted, an ADR is changed only by a new ADR that supersedes it.
- **Design document** (`docs/DESIGN.md`) is the architect-of-record document. Frozen versions are not edited in place for substance; changes go through ADR + a new version.
- **Releases**: maintainers cut releases via protected tags; CHANGELOG entries and compatibility notes are mandatory for every release.

## Scope and non-goals

The governance body may change implementation details but does not expand the project's scope without an RFC amending `docs/DESIGN.md` §3. Non-goals (no core fork, no model hosting, no auto-modification of policies, no exactly-once claims for external effects) are deliberate and require explicit reversal.

## Security

Security reports follow [SECURITY.md](SECURITY.md). Maintainers triage, fix and publish advisories; reporters are credited unless they ask otherwise.

## Licensing and contributions

- Project license: MIT. Contributions: MIT, inbound = outbound.
- DCO 1.1 sign-off required; no CLA.
- Trademarks: the name and logo are not licensed through the code license; forks must not imply endorsement or official status.

## Amendments

These rules can be amended by an RFC approved by the maintainers with lazy consensus. Changes to this document are public in git history.
