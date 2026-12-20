# M3 clean-room offline QEMU runtime install acceptance

- generated: 2026-12-20T14:35:23.362Z
- result: **PASS**

| Check | Result |
|---|---|
| emptyCleanHomeBeforeInstall | PASS |
| installerVerifiedZipAndBundle | PASS |
| installedIntoDshRuntimeDir | PASS |
| pluginDefaultResolverUsesInstalledRuntime | PASS |
| cleanPathHasNoDocker | PASS |
| realQemuSmokeFromCleanInstall | PASS |

- target: `C:\Users\Fancy\AppData\Local\Temp\cairnline-clean-home-T2vYDI\cairnline\runtime\qemu-container`
- plugin resolver: mode=container, blocked=false, bundleOk=true
- clean-room QEMU smoke: PASS (6/6 checks)

> Clean-room isolation on the same physical Windows host (fresh home/cache/temp, offline installer, sanitized PATH with no docker/qemu, no proxy env). No second physical clean machine was available; user previously deferred that machine test, this closes the install-from-release-zip + default plugin resolver path locally.
