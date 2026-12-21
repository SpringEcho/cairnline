> [中文](0001-adopt-design-and-name.md) | English

# ADR-0001: Adopt This Design and Name It Cairnline

- Status: Accepted
- Date: 2026-12-19
- Milestone: M0

## Context

DSH 0.3.0-rc.2 is a clean, replaceable agent kernel, but it is still a turn-level harness. We want to build a more powerful harness and distribute it publicly (MIT). We also need to confirm that the project name is not taken on npm or GitHub.

## Decision

1. **Adopt `docs/DESIGN.md` as the governing design document** (Frozen v1.0), with the approach being a **Harness+ overlay layer**: do not fork or patch the DSH kernel in place; deliver it as a DSH bundle / plugin, replacing implementations through existing seams.
2. **Name the project `Cairnline`**: cairn (a stack of waymarker stones, each verifiable stopping point along a journey) + line (route).
3. **Repository**: `https://github.com/SpringEcho/cairnline`, public, MIT.
4. **npm**: target scope `@cairnline/*` (as of the 2026-12-19 registry query, nothing is taken). Register at release time; if it is squatted, fall back to the single package names `dsh-cairnline` / `cairnline-harness`, both of which are free at that time.
5. **Governance**: MIT + DCO (`Signed-off-by`), no CLA required; maintainer model + RFC/ADR. Copyright line: `Copyright (c) 2026 Cairnline contributors`.

## Name Duplicate-Check Record (2026-12-19, engineering duplicate check, not legal advice)

| Name | npm | GitHub / Domain | Conclusion |
|---|---|---|---|
| Marathon (original working name) | `dsh-marathon` 0.0.2 is taken by another maintainer; `marathon` also exists | Used by others for a DSH long-task plugin | Discarded |
| Longhaul | `longhaul` is free, but `pi-longhaul` / `pi-longhaul-mem` exist | `Noah-OS/longhaul` (Claude Code long-session plugin) | Similar domain, discarded |
| Relayline | Free | `SUPERD6/relayline` (multi-agent hand-off) | Similar domain, discarded |
| Waystation | `dsh-waystation` 1.5.0 already exists | — | Already taken by a DSH plugin, discarded |
| Longwatch / Longkeep / Perdura | Free | Each has an agent project in the same domain | Similar domain, discarded |
| **Cairnline** | `cairnline`, `dsh-cairnline`, `cairnline-harness` all 404; `@cairnline` scope has no packages | `cairnline in:name` returns at most 6 small personal repos (max 1 star, mostly no description), no agent harness project with the same name; `SpringEcho/cairnline` 404 | **Adopted** |

A formal trademark search has not been done (not legal advice); a basic query is scheduled to be completed before M1.

## Consequences

- Documentation, package names, and the repository all use Cairnline; `@cairnline/*` is the planned scope.
- Upstream DSH is in the rc phase: each release pins a verified DSH version, CI runs dual-platform smoke tests, and installation artifacts are not modified.
- If the scope is unavailable at release time, fall back per item 4 without blocking code.
