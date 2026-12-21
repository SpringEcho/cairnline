> [中文](0058-qemu-release-zip-artifact.md) | English

# ADR-0058: QEMU Runtime Offline Release zip Artifact + Post-Extraction Smoke (M3 Container Delivery Closure)

- Status: Accepted; Date: 2026-12-20; Milestone: M3 `0.3.0-alpha.0`

## Implementation

- `scripts/package-qemu-release.mjs [--source <runtimeDir>] [--out-dir <dir>] [--version <ver>]`:
  1. Calls `build-qemu-offline-bundle.mjs` to build the bundle;
  2. Uses Windows built-in `tar.exe -a -c -f` to create the zip: `cairnline-qemu-runtime-<version>-win-x64.zip`;
  3. Computes the zip SHA-256, writes `.sha256` and `cairnline-qemu-runtime-release.json` (artifact zipPath/bytes/sha256, extractedDirName, verifiedExtracted, smoke checks/guest/mission);
  4. Extracts the zip to a brand-new temporary directory, uses `verifyQemuBundle` to verify the extracted manifest/asset hashes, then runs `scripts/m3-qemu-container-smoke.mjs` from the extracted directory to actually boot the QEMU microVM;
  5. Exits non-zero if smoke or verification fails; cleans up staging/extract temporary directories; artifacts remain in out-dir.
- Evidence (actual run in the current verification environment):
  - artifact: `<runtime-dir>/dist/cairnline-qemu-runtime-0.3.0-alpha.0-win-x64.zip`, size **301,428,438 bytes**, SHA-256 **614d9103947981ef460cf17f45a5ae27d25d582ec3897c27564baea089db7c7b**;
  - `verifiedExtracted: true`;
  - post-extraction real QEMU microVM smoke **PASS 6/6 checks** (Mission completed, Alpine 3.25.0 x86_64, nonLoopbackNics=0, evidence=1);
  - reports: `evals/reports/m3-qemu-release.json`, `m3-qemu-release-smoke.{json,md}`.

## Scope and Remaining Work

- The 301MB zip artifact is kept in the current verification environment's runtime directory / release output directory and is not committed to git; it is the Windows x64 offline runtime release artifact and currently still needs to be distributed together with the Cairnline release installer.
- Verification by extracting to a brand-new temporary directory in the current verification environment does not require the source runtime directory/network/Docker/WSL; installation acceptance on another "completely fresh machine with no cache" has not yet been performed (requires a truly clean runner/VM).
- Still incomplete: container worktree input/result return and container-based parallel fix acceptance, local small model bundled embedding/real inference, HITL auto-driving/notification, generic task board/ledger lock, M3 restart-resume comprehensive acceptance, `0.3.0-beta` release report.
