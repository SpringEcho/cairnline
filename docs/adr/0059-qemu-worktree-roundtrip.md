# ADR-0059：QEMU microVM worktree 快照输入 + guest 文件回传（M3 容器工作区闭环）

> [English](0059-qemu-worktree-roundtrip.en.md) | 中文

- 状态：Accepted；日期：2026-12-20；里程碑：M3 `0.3.0-alpha.0`

## 实现（`src/mission/qemu-container.js`）

- `collectWorktreeFiles(rootDir,{maxBytes=1MB})`：递归收集 UTF-8 文本文件（跳过 `.git`/`node_modules`/symlink/二进制含 NUL/超限文件），返回 `{name,data,mode}`（相对路径 posix）。
- `applyWorktreeFiles(rootDir, files)`：仅接受安全相对路径（拒绝绝对路径、`..`、`.git`、解析后逃出 root）；写入/覆盖 host worktree，返回 written 列表。
- `QemuContainerWorkerAdapter({...,syncWorktree?:boolean=false})`：
  - `run(input)` 若提供 `input.worktreePath` 且目录存在：收集快照作为 `worktreeFiles` 注入 guest `/workspace/**`（cpio builder 自动创建父目录，`.git/node_modules` 不注入）；
  - guest stdout JSON 信封可包含 `files: {name: content}`；adapter 返回 `files`；仅当 `syncWorktree:true` 时调用 `applyWorktreeFiles` 回写 host worktree（默认 false 不自动写入）。
- cpio 注入修复：`workspace` 以目录项（S_IFDIR）注入，父目录自动创建，避免 `/workspace` 成普通文件造成 Not a directory。

## 证据

- `tests/qemu-container.test.js` 6/6：新增 collect/apply（跳过 `.git/node_modules`/二进制、拒绝 traversal/绝对/.git）、adapter 注入快照与 `syncWorktree:true` 回写（默认不写）。
- 真实 QEMU microVM smoke `scripts/m3-qemu-worktree-smoke.mjs --runtime-dir <runtime-dir>/qemu-offline-bundle`：
  - guest 收到初始 `/workspace/shared.txt=value=base`；guest 内写入 `shared.txt=value=guest` 并在 JSON envelope 返回 `files:{shared.txt,new.txt}`；
  - host 仅在 syncWorktree:true 时回写：`shared.txt=value=guest`、`new.txt=created-in-vm`；`.git` 未注入；
  - 结果 **PASS 4/4 checks**：guestReceivedWorktreeSnapshot、sharedFileSyncedToHost、newFileCreatedInHost、dotGitExcluded；报告 `evals/reports/m3-qemu-worktree.{json,md}`。

## 仍未完成

- 容器版并行修复完整 e2e（多 microVM 并行 + MergeQueue 自动提交/冲突 resolver）尚未把此回传接成 worker adapter returning commits/branches；目前回传是文件 map，不是 git commit/artifact 格式。
- 本地小模型随包嵌入/真实推理、HITL 自动通知、通用任务板/账本锁、另一台干净机器从发行件验收、M3 重启综合验收、0.3.0-beta 仍未完成。
