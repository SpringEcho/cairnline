# ADR-0056：自包含 QEMU microVM 容器后端（M3 第二十二片）

> [English](0056-qemu-microvm-container-backend.en.md) | 中文

- 状态：Accepted；日期：2026-12-20；里程碑：M3 `0.3.0-alpha.0`（真实容器执行路径；离线安装包打包仍需收口）

## 背景与阻塞解除

当前验证环境没有 Docker/Podman/nerdctl/buildah、WSL 无发行版、无管理员权限安装 Hyper-V。为不再停留在 probe/fake-spawn，本片实现并实测 **QEMU TCG + Alpine Linux minirootfs 的 ephemeral microVM 容器后端**：不需要 Docker、WSL、WHPX 或管理员权限，使用随运行目录交付的 QEMU Windows x64 与 Alpine kernel/minirootfs。它是比进程沙箱更强隔离的 microVM 容器，而非 OCI/Docker 镜像格式（见范围）。

## 实现

### 运行时资产与 provisioning

- `scripts/provision-qemu-runtime.mjs --runtime-dir <dir>`（Windows x64）：用内置 curl 下载并 SHA-256 校验 QEMU 11.2 setup、Alpine vmlinuz-virt、Alpine 3.25.0 minirootfs；静默安装 QEMU 到 `<runtimeDir>/qemu`；写 manifest。资产不提交到 git（QEMU ~200MB installer/GPL-LGPL，Alpine MIT）；本地实际运行目录：`<runtime-dir>`。
- `--runtime-dir` / `CAIRNLINE_QEMU_RUNTIME_DIR` 指定运行目录。

### `src/mission/qemu-container.js`

- `minirootfsToCpio(tarGzPath)`：纯 JS 解析 Alpine tar.gz（保留 symlink/hardlink/dir/file）→ cpio newc → 注入 `/init`、`/worker.sh`、`/input.json`、`/workspace`；gzip 成每次运行独立 initramfs。
- `/init`（guest init）：mount proc/sys/devtmpfs/tmpfs；从 `/input.json` 设置 `CAIRNLINE_INPUT`；`cd /workspace`；输出 `__CAIRNLINE_BEGIN__`，执行 `/bin/sh /worker.sh`，输出 `__CAIRNLINE_EXIT__:<code>`、`__CAIRNLINE_END__`，poweroff。
- `QemuContainerBackend({runtimeDir?, qemuExe?, kernelPath?, rootfs?, memoryMb=256, timeoutMs=60000})`：
  - `status()` 检查 qemu exe/kernel/minirootfs 是否存在；缺失返回 `QEMU_RUNTIME_UNAVAILABLE` blocked；`requireOrBlock()` 抛结构化错误。
  - `run({script, input?, worktreeFiles?, timeoutMs?, memoryMb?})`：在内存构建 cpio.gz 写临时 initrd；spawn `qemu-system-x86_64 -accel tcg,thread=multi -m 256 -smp 1 -nic none -nographic -no-reboot -kernel vmlinuz-virt -initrd <temp> -append "console=ttyS0 rdinit=/init quiet panic=-1"`；超时 SIGKILL；解析 marker 输出（`QEMU_TIMEOUT` / `QEMU_NO_MARKERS` / 正常 `{output, exitCode, raw, durationMs, runtime, version}`）；清理临时 initrd。
- `QemuContainerWorkerAdapter({backend, script, id?, permanentOnNonZero?})`：立即实现 `worker.run`，输入 `{missionId,task,attempt,handoff}` 注入 `/input.json`；解析 guest stdout 的 JSON 信封/纯文本；guest 脚本非零退出 → `QEMU_WORKER_NONZERO`（默认 transient，可配 permanent）。
- 导出：`QemuContainerBackend`、`QemuContainerWorkerAdapter`、`minirootfsToCpio`、`QEMU_BLOCKED_CODE`。

## 实测证据（当前验证环境真实执行）

- `scripts/m3-qemu-container-smoke.mjs --runtime-dir <runtime-dir>`：
  - 真实启动 QEMU 11.2 TCG microVM（无 Docker/WSL/admin），Alpine 3.25.0 x86_64 guest；
  - MissionRuntime + MissionDriver.runUntilIdle 用 `QemuContainerWorkerAdapter` 执行 worker 脚本；
  - guest 输出：`alpine=3.25.0`、`arch=x86_64`、`nonLoopbackNics=0`、`rootMounts=1`、input 回显；
  - 结果 **PASS 6/6 checks**：qemuRuntimeAvailable、missionCompleted、workerEnvelopeParsed、guestIsAlpineLinux、noNonLoopbackNetwork、evidenceRecorded；mission completed、attempt settled、evidence=1。
  - 报告：`evals/reports/m3-qemu-container.{json,md}`。
- 单测 `tests/qemu-container.test.js` 3/3：缺 runtime 显式 blocked（不 spawn）；adapter JSON envelope/纯文本/非零退出；构造校验与 blocked 传播。
- 运行时隔离：无磁盘、`-nic none`（无外部 NIC）、initramfs 临时内存 rootfs、256MB 内存上限、每 attempt 独立 guest；QEMU TCG 软件仿真不依赖 WHPX/管理员。

## 范围与仍未完成

- **非 OCI/Docker 镜像**：这是 QEMU microVM 容器（更强隔离但启动较重 ~8s），不是 Docker/Podman OCI runtime；`ContainerWorkerAdapter`（OCI CLI 路径）保留独立。
- **运行时资产不随 git 提交**：由 `scripts/provision-qemu-runtime.mjs` 下载到运行目录并 SHA-256 校验；要实现“随安装目录自包含交付/离线安装包”，还需把这些资产打包进发布安装器或离线 bundle（许可证/哈希已固定）。当前当前验证环境运行目录已实际安装并验证。
- guest 内 worker 以 root 运行（限制在无盘/无网络 microVM 内）；如需 guest 内非 root 可后续加 setpriv/su。
- 未做：真实冲突 worker 在容器内跑并行修复端到端（目前 QEMU 验收为单任务）、本地小模型随包嵌入、HITL 自动通知、通用任务板/账本锁、发布安装器打包；`0.3.0-beta` 仍未发布。
