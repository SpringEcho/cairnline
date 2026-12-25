# Security Policy

> [中文](SECURITY.zh.md) | English

## Reporting a vulnerability

**Do not open a public issue, discussion or pull request for security problems.**

Report privately through GitHub's [Security Advisories](https://github.com/SpringEcho/cairnline/security/advisories/new) for this repository. If advisories are unavailable, contact the maintainer through the GitHub profile [@SpringEcho](https://github.com/SpringEcho) and ask for a private channel before sharing details.

Please include:

- affected version / commit and DSH version;
- the profile and configuration relevant to the issue;
- minimal reproduction steps or proof of concept;
- impact assessment (what an attacker could do);
- any suggested mitigation.

We aim to acknowledge reports within 72 hours and give a status update within 7 days, best effort. We will coordinate disclosure with you; please give us a reasonable window to ship a fix before publishing.

## Scope

In scope (once code exists):

- Cairnline packages: policy engine, approvals/grants, credential broker, command/tool mediation, sandbox/container integration, MCP/HTTP adapters, storage, plugin packaging and release pipeline.
- Default policies and configurations that silently weaken a documented boundary.
- Supply-chain issues in our published packages (for example typosquatting under our scope, compromised release credentials).

Out of scope for this repository:

- vulnerabilities in DSH itself or third-party plugins — report them to their maintainers (we are happy to help route);
- missing hardening that is explicitly documented as a non-goal or residual risk (for example running untrusted code without the container backend);
- issues that require a compromised host account or physical access.

## Supported versions

| Version | Supported |
|---|---|
| M0 (docs only) | n/a — no runtime code yet |
| 0.1.x and later | security fixes on the latest minor; older minors on a best-effort basis |

## Security advisories and announcements

- Confirmed vulnerabilities affecting a released Cairnline version are published as a GitHub Security Advisory (GHSA) in this repository; we request a CVE when the impact and ecosystem warrant it.
- Each advisory states affected versions/commits, fixed version, severity, mitigation/workaround, and credit (unless the reporter prefers to stay anonymous).
- Announcements are made through the repository Security Advisories page, GitHub Releases and the Security section of CHANGELOG; no details are published in a public issue before an advisory/fix is available.
- Target timeline: acknowledge within 72 hours, status update within 7 days, coordinated disclosure normally within 90 days of a valid report (or earlier by mutual agreement). If a report is declined or out of scope, we explain why and suggest the right maintainer when possible.
- Policy-guard hardening that changes default approval/deny behavior is documented in ADRs and CHANGELOG so operators can review allow/deny/disable switches before upgrading.

## Policy reference

- Operator-facing policy reference: [docs/policy.md](docs/policy.md).

## Design intent

Cairnline's threat model and known limitations live in [docs/DESIGN.md](docs/DESIGN.en.md) §9.7 and §16. In particular: Cairnline is not a kernel-level sandbox by itself; the container backend (mandatory from M3, shipped with the installation) is the intended strong-isolation boundary, and Windows file policies remain partial. Reports that show a documented boundary can be bypassed are in scope.
