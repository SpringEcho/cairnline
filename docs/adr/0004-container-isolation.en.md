> [中文](0004-container-isolation.md) | English

# ADR-0004: Isolation — M3 Container Backend Mandatory, Strong Isolation Delivered Self-Contained in the Installation Directory

- Status: Accepted
- Date: 2026-12-19
- Milestone: Decided in M0; must be delivered in M3

## Context

DSH's sandbox seam only expresses file write policies; Windows ACL is only `partial`, and additional writable roots only apply to file tools, while pwsh/PTC are not constrained by them. Untrusted code and strong isolation require a real boundary. The user explicitly requires: the container backend is mandatory in M3, and strong isolation goes inside the installed folder.

## Decision

1. **Mandatory delivery in M3**: The container backend is not a preview and not an optional add-on; M3's exit criteria include being able to run container workers immediately after installing Cairnline on a **clean machine without a globally installed Docker**.
2. **Self-contained in the installation directory**: The assets required for strong isolation are installed with Cairnline in its own directory (e.g., `$DSH_HOME/cairnline/runtime/`): container runtime bootstrap/launcher, read-only root filesystem or image templates, default policies, checksum manifests, and version numbers. The installer verifies hashes; the runtime and plugin are released at the same version, upgraded together, and rolled back together.
3. **No dependency on user global preinstallation**: Do not treat "Docker/Podman exists on the system" as a default prerequisite; if the host platform does not support the required virtualization/isolation primitives, the preflight failure must explicitly be `blocked(reason=isolation-unavailable)`, and **must not silently degrade** to weak isolation.
4. **Default path**: From M3 onward, the isolation method for untrusted code and default parallel workers is container; worktree / snapshot / in-place are only used as explicitly policy-permitted degradation or read-only scenarios, and are labeled in the UI and reports.
5. **Worker semantics**: Each Attempt gets an independent container and workspace copy; artifacts are brought back via a content-addressed artifact repository; network is denied by default and allowed per policy; credentials do not land in the container filesystem in plaintext and are injected on demand for short durations; resource limits (CPU/memory/disk/wall clock) are enforced by the container backend.
6. **Cross-platform**: Windows is a first-class target, while also supporting available platforms on macOS/Linux; the availability matrix for each platform is written to `docs/compatibility.md`. Evaluation fixtures include security cases where "escape/privilege escalation attempts should be rejected or restricted".

## Consequences

- The installation package grows significantly and requires distributing runtime assets per platform; CI must include container smoke tests and security regressions.
- Development complexity increases (lifecycle, networking, file synchronization, cleanup); failures must not be masked by "degrade when there is no container".
- Provides stronger default isolation than DSH's currently installed sandbox, but it is still process/kernel-level isolation rather than formal verification; residual risks are written into the threat model.
