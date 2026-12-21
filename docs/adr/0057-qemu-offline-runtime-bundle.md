# ADR-0057：QEMU 离线运行时 bundle（M3 容器交付收口第一步）

> [English](0057-qemu-offline-runtime-bundle.en.md) | 中文

- 状态：Accepted；日期：2026-12-20；里程碑：M3 `0.3.0-alpha.0`

## 实现

- `verifyQemuBundle(bundleDir)`（`src/mission/qemu-container.js` 导出自 `src/index.js`）：
  - 读取 `<bundleDir>/manifest.json`；要求 `assets` 含 `qemu/qemu-system-x86_64.exe`、`cache/vmlinuz-virt`、`cache/alpine-minirootfs.tar.gz`；
  - 拒绝 `..`/绝对路径资产项；逐文件计算 SHA-256 与 manifest 比对；返回 `{ok, errors, manifest}`。
- `scripts/build-qemu-offline-bundle.mjs --source <runtimeDir> --out <bundleDir>`：
  - 校验源运行时必需文件（qemu-system-x86_64.exe / qemu-system-x86_64w.exe / vmlinuz-virt / alpine-minirootfs.tar.gz）；若源 manifest 含 kernel/minirootfs 哈希则核对；
  - 复制 `<source>/qemu/**` 与 cache kernel/minirootfs 到独立 `<bundleDir>`（不含缓存安装器/parts/rootfs 垃圾）；
  - 生成 `manifest.json`：`format:'cairnline-qemu-offline-bundle-v1'`、qemuVersion 11.2.0、alpineVersion 3.25.0、platform windows-x64、qemuExecutable、kernel、rootfs、各资产 SHA-256；
  - 构建后立即 `verifyQemuBundle`，失败抛错。
- 证据：`tests/qemu-container.test.js` 4/4（新增 verifyQemuBundle：缺 manifest、有效 bundle、篡改 kernel 检测、路径逃逸检测）；当前验证环境实测：
  - `node scripts/build-qemu-offline-bundle.mjs --source <runtime-dir> --out <runtime-dir>/qemu-offline-bundle` → built & verified；
  - `node scripts/m3-qemu-container-smoke.mjs --runtime-dir <runtime-dir>/qemu-offline-bundle --out evals/reports/m3-qemu-container-offline.json` 从离线 bundle 独立启动真实 QEMU microVM → **PASS 6/6 checks**（Alpine 3.25 x86_64、nonLoopbackNics=0、mission completed、evidence=1），报告 `evals/reports/m3-qemu-container-offline.{json,md}`。

## 范围与仍未完成

- Bundle 是独立目录（`qemu/` + `cache/` + `manifest.json`），当前生成在当前验证环境运行目录、不提交 git（体积大）；未做成发布安装器/MSI/离线 zip 发行件，也未在“全新无 QEMU/Alpine 缓存、无网络”的干净机器上从 bundle 安装验收（当前验证环境 bundle 是自包含目录，不依赖源 runtime 或网络）。
- QEMU microVM 仍非 OCI/Docker 镜像；guest worker 仍为 root；容器内并行修复 worktree 输入/回传闭环、容器版并行修复验收、本地小模型随包嵌入、HITL 真实驱动/通知、通用任务板/账本锁、M3 重启续跑验收与 `0.3.0-beta` 发布仍未完成。
