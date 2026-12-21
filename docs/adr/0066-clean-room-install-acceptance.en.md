> [中文](0066-clean-room-install-acceptance.md) | English

# ADR-0066: Clean-room offline installation acceptance (release zip → default runtime directory → real QEMU smoke)

- Status: Accepted; Date: 2026-12-20; Milestone: M3 `0.3.0-beta`

## Acceptance script `scripts/m3-clean-room-install-smoke.mjs`

With a brand-new empty temporary home/cache/temp, execute:

1. `scripts/install-qemu-runtime.mjs --zip <release zip> --target <freshHome>/cairnline/runtime/qemu-container`:
   - Verify zip SHA-256 `614d9103947981ef460cf17f45a5ae27d25d582ec3897c27564baea089db7c7b`;
   - Extract to staging → `verifyQemuBundle` → write to target → write `installed.json`;
2. Start Node with a **sanitized environment**:
   - `PATH=C:\Windows\System32;C:\Windows` (no docker/podman/qemu);
   - No HTTP(S)_PROXY, no `CAIRNLINE_QEMU_RUNTIME_DIR`;
   - Call `createQemuIsolation({dataDir: <freshHome>/cairnline, config:{}, env:{}})`, verify it resolves by default to `<freshHome>/cairnline/runtime/qemu-container` and that `mode=container, blocked=false, bundleOk=true`;
3. Run `scripts/m3-qemu-container-smoke.mjs` from that target with the same sanitized environment, actually starting a QEMU microVM.

## Measured results

`evals/reports/m3-clean-room-install.{json,md}`: **PASS 6/6 checks**

- emptyCleanHomeBeforeInstall: before installation, freshHome/cairnline does not exist and there is no cache
- installerVerifiedZipAndBundle
- installedIntoDshRuntimeDir: manifest.json + installed.json are in the default runtime path
- pluginDefaultResolverUsesInstalledRuntime: mode=container, blocked=false, bundleOk=true
- cleanPathHasNoDocker: `where docker` fails under the sanitized PATH
- realQemuSmokeFromCleanInstall: real QEMU microVM smoke PASS 6/6 under the sanitized environment (Alpine 3.25 x86_64, nonLoopbackNics=0, mission completed, evidence=1)

## Scope (as-is)

- This is a **clean-room acceptance** on the same physical Windows host (fresh home/cache/temp, offline installer, no proxy, minimal PATH without docker/qemu); it is not an installation acceptance on a second physical machine (an independent physical Windows machine has not yet been verified).
- The installer depends only on Windows' built-in `tar.exe` and Node; it does not access the network and does not require administrator privileges; the QEMU runtime comes from the already-built release zip (external assets are not committed to git).
