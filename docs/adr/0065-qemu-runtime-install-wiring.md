# ADR-0065：QEMU runtime 安装接入插件默认隔离路径 + 离线安装器

> [English](0065-qemu-runtime-install-wiring.en.md) | 中文

- 状态：Accepted；日期：2026-12-20；里程碑：M3 `0.3.0-beta`

## 实现

- `src/config.js`：`mission.isolation = {mode:'container', runtime:'qemu', runtimeDir:'', memoryMb:256, timeoutMs:90000, allowWorktreeFallback:false}`；`mission.localModel = {enabled:true, runtimeDir:'', timeoutMs:30000, maxTokens:24, temp:0, seed:1}`。
- `src/mission/qemu-container.js`：`createQemuIsolation({dataDir,config,env})`
  - runtimeDir 解析顺序：`config.runtimeDir` → `CAIRNLINE_QEMU_RUNTIME_DIR` → `<dataDir>/runtime/qemu-container`（默认 dataDir 即 `$DSH_HOME/cairnline`）；
  - 构造 `QemuContainerBackend`；若存在 `manifest.json` 则 `verifyQemuBundle` 逐文件 SHA-256 校验；缺失/哈希不符返回显式 blocked（`QEMU_RUNTIME_UNAVAILABLE` / `QEMU_BUNDLE_INVALID`）；
  - 默认 `mode:'container'`；`mode:'worktree'` 只有同时 `allowWorktreeFallback:true` 才生效；`requireContainer()` 不可用时抛错，不静默降级；
  - `createWorker({worktreeManager,script})` 返回 `QemuWorktreeWorkerAdapter`。
- `src/mission/local-model.js`：`LlamaCliModelAdapter` 默认 runtimeDir 改为 `$DSH_HOME/cairnline/runtime/local-model`（可 env/options 覆盖）；新增 `createLocalModelRuntime({dataDir,config,env})` 解析默认路径 + status。
- `src/index.js` apply：初始化 `ctx.cairnlineIsolation = createQemuIsolation(...)`、`ctx.cairnlineLocalModel = createLocalModelRuntime(...)`（ctx 只读则仍导出 helper）；runtime 缺失不会让插件加载失败，但状态为 blocked。
- `scripts/install-qemu-runtime.mjs --zip <release.zip> --target <dir>`：
  - 若 sibling `.sha256` 存在则校验 zip SHA-256；
  - `tar.exe` 解压到 staging → `verifyQemuBundle`（manifest/路径/哈希）→ 原子替换 target（备份回滚）→ 安装后再次 verify → 写 `installed.json`（zipPath/zipSha256/bundleManifest/target）；
  - 纯离线、无网络、无管理员、无全局 Docker 依赖。
- 已安装 release zip（SHA-256 `614d9103...`）到 `$DSH_HOME/cairnline/runtime/qemu-container`；local model runtime 安装到 `$DSH_HOME/cairnline/runtime/local-model`；插件热重载验证成功。
- 证据：`tests/qemu-isolation-wiring.test.js` 2/2（默认 container、缺 runtime blocked 不降级、默认路径解析、manifest 哈希校验、篡改→QEMU_BUNDLE_INVALID、显式 worktree fallback）；`tests/local-model.test.js` 4/4（新增默认路径/status）。ADR-0066 的 clean-room 安装验收通过。
