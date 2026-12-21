# ADR-0066：干净环境离线安装验收（release zip → 默认 runtime 目录 → 真实 QEMU smoke）

> [English](0066-clean-room-install-acceptance.en.md) | 中文

- 状态：Accepted；日期：2026-12-20；里程碑：M3 `0.3.0-beta`

## 验收脚本 `scripts/m3-clean-room-install-smoke.mjs`

全新空临时 home/cache/temp，执行：

1. `scripts/install-qemu-runtime.mjs --zip <release zip> --target <freshHome>/cairnline/runtime/qemu-container`：
   - 校验 zip SHA-256 `614d9103947981ef460cf17f45a5ae27d25d582ec3897c27564baea089db7c7b`；
   - 解压 staging → `verifyQemuBundle` → 写入 target → 写 `installed.json`；
2. 以 **sanitized 环境** 启动 Node：
   - `PATH=C:\Windows\System32;C:\Windows`（无 docker/podman/qemu）；
   - 无 HTTP(S)_PROXY、无 `CAIRNLINE_QEMU_RUNTIME_DIR`；
   - 调用 `createQemuIsolation({dataDir: <freshHome>/cairnline, config:{}, env:{}})`，验证默认解析到 `<freshHome>/cairnline/runtime/qemu-container` 且 `mode=container, blocked=false, bundleOk=true`；
3. 以同一 sanitized 环境从该 target 运行 `scripts/m3-qemu-container-smoke.mjs`，真实启动 QEMU microVM。

## 实测结果

`evals/reports/m3-clean-room-install.{json,md}`：**PASS 6/6 checks**

- emptyCleanHomeBeforeInstall：安装前 freshHome/cairnline 不存在、无 cache
- installerVerifiedZipAndBundle
- installedIntoDshRuntimeDir：manifest.json + installed.json 在默认 runtime 路径
- pluginDefaultResolverUsesInstalledRuntime：mode=container、blocked=false、bundleOk=true
- cleanPathHasNoDocker：sanitized PATH 下 `where docker` 失败
- realQemuSmokeFromCleanInstall：sanitized 环境下真实 QEMU microVM smoke PASS 6/6（Alpine 3.25 x86_64、nonLoopbackNics=0、mission completed、evidence=1）

## 范围（如实）

- 这是同一台物理 Windows 主机上的**干净环境验收**（fresh home/cache/temp、离线安装器、无代理、极简 PATH 无 docker/qemu）；不是第二台物理机器安装验收（独立物理 Windows 机器尚未验证）。
- 安装器只依赖 Windows 自带 `tar.exe` 与 Node；不联网、不需要管理员；QEMU 运行时来自已构建的 release zip（外部资产不提交 git）。
