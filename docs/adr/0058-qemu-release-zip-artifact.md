# ADR-0058：QEMU 运行时离线发布 zip 产物 + 解压后 smoke（M3 容器交付收口）

> [English](0058-qemu-release-zip-artifact.en.md) | 中文

- 状态：Accepted；日期：2026-12-20；里程碑：M3 `0.3.0-alpha.0`

## 实现

- `scripts/package-qemu-release.mjs [--source <runtimeDir>] [--out-dir <dir>] [--version <ver>]`：
  1. 调用 `build-qemu-offline-bundle.mjs` 构建 bundle；
  2. 用 Windows 内置 `tar.exe -a -c -f` 打 zip：`cairnline-qemu-runtime-<version>-win-x64.zip`；
  3. 计算 zip SHA-256，写 `.sha256` 与 `cairnline-qemu-runtime-release.json`（artifact zipPath/bytes/sha256、extractedDirName、verifiedExtracted、smoke checks/guest/mission）；
  4. 将 zip 解压到全新临时目录，`verifyQemuBundle` 校验解压后的 manifest/资产哈希，再从解压目录运行 `scripts/m3-qemu-container-smoke.mjs` 真实启动 QEMU microVM；
  5. smoke 失败或校验失败即退出非零；清理 staging/extract 临时目录；产物保留在 out-dir。
- 证据（当前验证环境真实运行）：
  - artifact：`<runtime-dir>/dist/cairnline-qemu-runtime-0.3.0-alpha.0-win-x64.zip`，大小 **301,428,438 bytes**，SHA-256 **614d9103947981ef460cf17f45a5ae27d25d582ec3897c27564baea089db7c7b**；
  - `verifiedExtracted: true`；
  - 解压后真实 QEMU microVM smoke **PASS 6/6 checks**（Mission completed、Alpine 3.25.0 x86_64、nonLoopbackNics=0、evidence=1）；
  - 报告：`evals/reports/m3-qemu-release.json`、`m3-qemu-release-smoke.{json,md}`。

## 范围与剩余

- Zip 产物 301MB 保留在当前验证环境运行目录/发行输出目录，不提交 git；它是 Windows x64 离线运行时发行件，目前仍需随 Cairnline 发布安装器一起分发。
- 当前验证环境解压到全新临时目录验证不需要源 runtime 目录/网络/Docker/WSL；尚未在另一台“全新无任何缓存机器”上安装验收（需真正干净 runner/VM）。
- 仍未完成：容器内 worktree 输入/结果回传与容器版并行修复验收、本地小模型随包嵌入/真实推理、HITL 自动驱动/通知、通用任务板/账本锁、M3 重启续跑综合验收、`0.3.0-beta` 发布报告。
