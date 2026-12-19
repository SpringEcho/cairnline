# Contributing to Cairnline

Thanks for your interest. Cairnline is in **M0** (design frozen, no implementation code yet). This guide describes how we will work from M1 onward.

## Ground rules

- Be respectful — see [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).
- Security issues never go in public issues or pull requests — see [SECURITY.md](SECURITY.md).
- Big changes start as an issue / RFC and, when they change architecture or defaults, an [ADR](docs/adr/README.md).
- Read [docs/DESIGN.md](docs/DESIGN.md) before proposing changes to behavior it defines. If your change contradicts it, say so explicitly and propose an ADR amendment.

## Sign-off (DCO)

We use the Developer Certificate of Origin 1.1, not a CLA. Every commit must carry a sign-off:

```
git commit -s -m "docs: clarify budget reservation"
```

which appends:

```
Signed-off-by: Your Name <you@example.com>
```

By signing off you certify you have the right to submit the contribution under the project's MIT license. Contributions are inbound = outbound under MIT.

## Proposing changes

1. **Small fixes** (typos, docs clarity, tests): open a pull request directly.
2. **Features and behavior changes**: open a feature request issue first; reference the milestone (M1–M4) and design section.
3. **Architecture / public API / policy default / security boundary**: write an RFC issue using the RFC template; once lazy consensus is reached, record the outcome as an ADR in `docs/adr/`.
4. **Do not** open a PR that modifies `docs/DESIGN.md`'s frozen decisions without an ADR. Documents are versioned; `Frozen v1.0` stays the M0 baseline.

## Pull requests

- One logical change per PR; keep diffs reviewable.
- Conventional Commit style for titles: `feat:`, `fix:`, `docs:`, `test:`, `refactor:`, `chore:`, `chore(release):`.
- Link the related issue. Describe **what/why/how verified**; include screenshots or sample output when relevant.
- CI (from M1): type-check, unit tests, license check, DSH compatibility smoke test on `ubuntu-latest` and `windows-latest`. A red CI is not merged.
- At least one maintainer approval is required.
- Update docs when behavior changes. The design document is the source of truth; ADRs record rationale.

## Development setup (from M1)

- Runtime baseline: Node.js per the DSH engine requirements (currently `^24.22.3 || >=26.13.1`); exact toolchain and pnpm version will be pinned in the repository at M1.
- Local development never patches the installed DSH package. Build and run through a DSH profile that loads Cairnline as a bundle; keep backups of `cordis.patch.yml` as described in the user docs.
- Secrets never go into the repo, tests, fixtures, logs or screenshots. Use environment variables / the credential broker; `.env*` files are ignored.

## Tests and evaluations

- Bug fixes come with a regression test.
- Durability claims need crash-point tests (write before ack, recovery from checkpoint, lease expiry).
- Security rules need negative tests: a denied action must stay denied and be audited.
- User-visible "more powerful" claims need an entry in `evals/` and a baseline comparison report; do not add marketing numbers without a reproducible fixture.

## Documentation language

- `README.md`, `CONTRIBUTING.md`, `SECURITY.md`, code comments and API docs: English.
- `docs/DESIGN.md` and ADRs: Chinese is the current primary; English translations/abstracts are welcome and tracked as follow-ups. Keep links working across both.

## License headers

Source files added from M1 should carry the SPDX identifier:

```
// SPDX-License-Identifier: MIT
```

Third-party code must be compatible with our dependency policy (MIT / Apache-2.0 / BSD / ISC in core). Disclose new dependencies and their licenses in the PR.
