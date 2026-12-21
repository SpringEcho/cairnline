> [中文](0065-qemu-runtime-install-wiring.md) | English

# ADR-0065: QEMU runtime installation integrated into plugin default isolation path + offline installer

- Status: Accepted; Date: 2026-12-20; Milestone: M3 `0.3.0-beta`

## Implementation

- `src/config.js`: `mission.isolation = {mode:'container', runtime:'qemu', runtimeDir:'', memoryMb:256, timeoutMs:90000, allowWorktreeFallback:false}`; `mission.localModel = {enabled:true, runtimeDir:'', timeoutMs:30000, maxTokens:24, temp:0, seed:1}`.
- `src/mission/qemu-container.js`: `createQemuIsolation({dataDir,config,env})`
  - runtimeDir resolution order: `config.runtimeDir` → `CAIRNLINE_QEMU_RUNTIME_DIR` → `<dataDir>/runtime/qemu-container` (default dataDir is `$DSH_HOME/cairnline`);
  - constructs `QemuContainerBackend`; if `manifest.json` exists, `verifyQemuBundle` performs per-file SHA-256 verification; missing/hash mismatch returns an explicit blocked state (`QEMU_RUNTIME_UNAVAILABLE` / `QEMU_BUNDLE_INVALID`);
  - default `mode:'container'`; `mode:'worktree'` only takes effect when `allowWorktreeFallback:true` is also set; `requireContainer()` throws when unavailable, with no silent fallback;
  - `createWorker({worktreeManager,script})` returns `QemuWorktreeWorkerAdapter`.
- `src/mission/local-model.js`: `LlamaCliModelAdapter` default runtimeDir changed to `$DSH_HOME/cairnline/runtime/local-model` (overridable via env/options); added `createLocalModelRuntime({dataDir,config,env})` to resolve the default path + status.
- `src/index.js` apply: initializes `ctx.cairnlineIsolation = createQemuIsolation(...)`, `ctx.cairnlineLocalModel = createLocalModelRuntime(...)` (if ctx is read-only, helpers are still exported); a missing runtime does not cause plugin loading to fail, but the status is blocked.
- `scripts/install-qemu-runtime.mjs --zip <release.zip> --target <dir>`:
  - if a sibling `.sha256` exists, verifies the zip SHA-256;
  - `tar.exe` extracts to staging → `verifyQemuBundle` (manifest/paths/hashes) → atomic replacement of target (backup rollback) → verify again after installation → write `installed.json` (zipPath/zipSha256/bundleManifest/target);
  - fully offline, no network, no administrator privileges, no global Docker dependency.
- Installed release zip (SHA-256 `614d9103...`) to `$DSH_HOME/cairnline/runtime/qemu-container`; local model runtime installed to `$DSH_HOME/cairnline/runtime/local-model`; plugin hot-reload verification succeeded.
- Evidence: `tests/qemu-isolation-wiring.test.js` 2/2 (default container, missing runtime blocked without fallback, default path resolution, manifest hash verification, tampering → QEMU_BUNDLE_INVALID, explicit worktree fallback); `tests/local-model.test.js` 4/4 (added default path/status). ADR-0066 clean-room installation acceptance passed.
