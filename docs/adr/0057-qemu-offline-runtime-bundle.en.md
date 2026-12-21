> [中文](0057-qemu-offline-runtime-bundle.md) | English

# ADR-0057: QEMU Offline Runtime Bundle (First Step of M3 Container Delivery Closure)

- Status: Accepted; Date: 2026-12-20; Milestone: M3 `0.3.0-alpha.0`

## Implementation

- `verifyQemuBundle(bundleDir)` (exported from `src/mission/qemu-container.js` via `src/index.js`):
  - Reads `<bundleDir>/manifest.json`; requires `assets` to contain `qemu/qemu-system-x86_64.exe`, `cache/vmlinuz-virt`, `cache/alpine-minirootfs.tar.gz`;
  - Rejects `..`/absolute-path asset entries; computes SHA-256 per file and compares against the manifest; returns `{ok, errors, manifest}`.
- `scripts/build-qemu-offline-bundle.mjs --source <runtimeDir> --out <bundleDir>`:
  - Validates required source runtime files (qemu-system-x86_64.exe / qemu-system-x86_64w.exe / vmlinuz-virt / alpine-minirootfs.tar.gz); if the source manifest contains kernel/minirootfs hashes, verifies them;
  - Copies `<source>/qemu/**` and the cache kernel/minirootfs into a standalone `<bundleDir>` (excluding cached installers/parts/rootfs junk);
  - Generates `manifest.json`: `format:'cairnline-qemu-offline-bundle-v1'`, qemuVersion 11.2.0, alpineVersion 3.25.0, platform windows-x64, qemuExecutable, kernel, rootfs, SHA-256 of each asset;
  - Immediately runs `verifyQemuBundle` after building; throws on failure.
- Evidence: `tests/qemu-container.test.js` 4/4 (new verifyQemuBundle cases: missing manifest, valid bundle, tampered kernel detection, path escape detection); measured in the current verification environment:
  - `node scripts/build-qemu-offline-bundle.mjs --source <runtime-dir> --out <runtime-dir>/qemu-offline-bundle` → built & verified;
  - `node scripts/m3-qemu-container-smoke.mjs --runtime-dir <runtime-dir>/qemu-offline-bundle --out evals/reports/m3-qemu-container-offline.json` independently boots a real QEMU microVM from the offline bundle → **PASS 6/6 checks** (Alpine 3.25 x86_64, nonLoopbackNics=0, mission completed, evidence=1), report `evals/reports/m3-qemu-container-offline.{json,md}`.

## Scope and Remaining Work

- The bundle is a standalone directory (`qemu/` + `cache/` + `manifest.json`), currently generated in the current verification environment's runtime directory and not committed to git (large size); it has not been packaged as a release installer/MSI/offline zip distribution, nor has installation from the bundle been accepted on a clean machine with "no QEMU/Alpine cache and no network" (the current verification environment's bundle is a self-contained directory that does not depend on the source runtime or network).
- The QEMU microVM is still not an OCI/Docker image; the guest worker is still root; the in-container parallel-fix worktree input/return closed loop, container-based parallel-fix acceptance, bundling of a local small model, real HITL driver/notifications, generic task board/ledger lock, M3 restart-resume acceptance, and the `0.3.0-beta` release remain incomplete.
