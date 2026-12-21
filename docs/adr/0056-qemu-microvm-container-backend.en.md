> [中文](0056-qemu-microvm-container-backend.md) | English

# ADR-0056: Self-contained QEMU microVM container backend (M3 slice 22)

- Status: Accepted; Date: 2026-12-20; Milestone: M3 `0.3.0-alpha.0` (real container execution path; offline installer packaging still needs to be finalized)

## Background and unblocking

The current verification environment has no Docker/Podman/nerdctl/buildah, no WSL distro, and no admin privileges to install Hyper-V. To stop at probe/fake-spawn no longer, this slice implements and verifies an **ephemeral microVM container backend using QEMU TCG + Alpine Linux minirootfs**: it requires no Docker, WSL, WHPX, or admin privileges, and uses the QEMU Windows x64 and Alpine kernel/minirootfs delivered with the runtime directory. It is a microVM container with stronger isolation than a process sandbox, not an OCI/Docker image format (see Scope).

## Implementation

### Runtime assets and provisioning

- `scripts/provision-qemu-runtime.mjs --runtime-dir <dir>` (Windows x64): uses built-in curl to download and SHA-256 verify the QEMU 11.2 setup, Alpine vmlinuz-virt, and Alpine 3.25.0 minirootfs; silently installs QEMU to `<runtimeDir>/qemu`; writes a manifest. Assets are not committed to git (QEMU ~200MB installer/GPL-LGPL, Alpine MIT); actual local runtime directory: `<runtime-dir>`.
- `--runtime-dir` / `CAIRNLINE_QEMU_RUNTIME_DIR` specifies the runtime directory.

### `src/mission/qemu-container.js`

- `minirootfsToCpio(tarGzPath)`: pure JS parses Alpine tar.gz (preserving symlink/hardlink/dir/file) → cpio newc → injects `/init`, `/worker.sh`, `/input.json`, `/workspace`; gzips into a per-run independent initramfs.
- `/init` (guest init): mounts proc/sys/devtmpfs/tmpfs; sets `CAIRNLINE_INPUT` from `/input.json`; `cd /workspace`; outputs `__CAIRNLINE_BEGIN__`, executes `/bin/sh /worker.sh`, outputs `__CAIRNLINE_EXIT__:<code>`, `__CAIRNLINE_END__`, poweroff.
- `QemuContainerBackend({runtimeDir?, qemuExe?, kernelPath?, rootfs?, memoryMb=256, timeoutMs=60000})`:
  - `status()` checks whether qemu exe/kernel/minirootfs exist; if missing, returns `QEMU_RUNTIME_UNAVAILABLE` blocked; `requireOrBlock()` throws a structured error.
  - `run({script, input?, worktreeFiles?, timeoutMs?, memoryMb?})`: builds cpio.gz in memory and writes a temporary initrd; spawns `qemu-system-x86_64 -accel tcg,thread=multi -m 256 -smp 1 -nic none -nographic -no-reboot -kernel vmlinuz-virt -initrd <temp> -append "console=ttyS0 rdinit=/init quiet panic=-1"`; SIGKILL on timeout; parses marker output (`QEMU_TIMEOUT` / `QEMU_NO_MARKERS` / normal `{output, exitCode, raw, durationMs, runtime, version}`); cleans up temporary initrd.
- `QemuContainerWorkerAdapter({backend, script, id?, permanentOnNonZero?})`: immediately implements `worker.run`, injects input `{missionId,task,attempt,handoff}` into `/input.json`; parses guest stdout JSON envelope/plain text; guest script non-zero exit → `QEMU_WORKER_NONZERO` (transient by default, configurable to permanent).
- Exports: `QemuContainerBackend`, `QemuContainerWorkerAdapter`, `minirootfsToCpio`, `QEMU_BLOCKED_CODE`.

## Verification evidence (real execution in the current verification environment)

- `scripts/m3-qemu-container-smoke.mjs --runtime-dir <runtime-dir>`:
  - Really boots a QEMU 11.2 TCG microVM (no Docker/WSL/admin), Alpine 3.25.0 x86_64 guest;
  - MissionRuntime + MissionDriver.runUntilIdle executes the worker script using `QemuContainerWorkerAdapter`;
  - Guest output: `alpine=3.25.0`, `arch=x86_64`, `nonLoopbackNics=0`, `rootMounts=1`, input echo;
  - Result **PASS 6/6 checks**: qemuRuntimeAvailable, missionCompleted, workerEnvelopeParsed, guestIsAlpineLinux, noNonLoopbackNetwork, evidenceRecorded; mission completed, attempt settled, evidence=1.
  - Report: `evals/reports/m3-qemu-container.{json,md}`.
- Unit tests `tests/qemu-container.test.js` 3/3: missing runtime explicitly blocked (no spawn); adapter JSON envelope/plain text/non-zero exit; constructor validation and blocked propagation.
- Runtime isolation: no disk, `-nic none` (no external NIC), initramfs temporary in-memory rootfs, 256MB memory limit, independent guest per attempt; QEMU TCG software emulation does not depend on WHPX/admin.

## Scope and remaining work

- **Not an OCI/Docker image**: this is a QEMU microVM container (stronger isolation but heavier startup ~8s), not a Docker/Podman OCI runtime; `ContainerWorkerAdapter` (OCI CLI path) remains separate.
- **Runtime assets are not committed to git**: downloaded to the runtime directory by `scripts/provision-qemu-runtime.mjs` and SHA-256 verified; to achieve "self-contained delivery with the install directory/offline installer", these assets still need to be packaged into the release installer or offline bundle (licenses/hashes are already fixed). The runtime directory in the current verification environment has actually been installed and verified.
- The worker inside the guest runs as root (confined within a diskless/networkless microVM); if non-root inside the guest is needed, setpriv/su can be added later.
- Not done: end-to-end parallel repair with real conflicting workers running inside containers (currently QEMU acceptance is single-task), embedding a local small model with the package, HITL automatic notification, generic task board/ledger lock, release installer packaging; `0.3.0-beta` is still unreleased.
