# ADR-0060：QEMU microVM 容器版并行修复端到端验收（M3 退出标准）

> [English](0060-container-parallel-repair-acceptance.en.md) | 中文

- 状态：Accepted；日期：2026-12-20；里程碑：M3 `0.3.0-alpha.0`

## 实现

- `QemuWorktreeWorkerAdapter({backend, script, worktreeManager, baseRef, id})`（`src/mission/qemu-container.js` 导出）：
  1. 按 attempt 创建独立 host worktree/branch；
  2. 用 `QemuContainerWorkerAdapter(syncWorktree:true)` 把 worktree 文本快照注入 guest `/workspace`；输入 task/attempt 简化为 `{id,goal}`/`{id,epoch}` 供 guest 解析；
  3. guest 在容器内修改 `/workspace` 并通过 JSON envelope `files` 返回变更；host 校验安全路径后回写 worktree；
  4. `WorktreeManager.commitWorktree` 在 host worktree 提交，返回 `output:{...,branch,commit,worktreePath}`，可直接被 `MissionDriver.runParallel({mergeQueue})` 自动入队。
- `scripts/m3-qemu-parallel-repair-smoke.mjs`：临时真实 git repo + 4 个任务（a 写 a.txt、b 写 b.txt、c/d 修改 shared.txt 制造冲突）→ `runParallel(concurrency=2)`，每个任务独立 QEMU microVM worker + 独立 worktree/branch → 自动 MergeQueue drain + resolver 解决 shared.txt 冲突为 `value=resolved-c+d` → 验证 integration 分支文件与主工作区不变。

## 实测结果

- `smoke:qemu-parallel-repair --runtime-dir <runtime-dir>/qemu-offline-bundle`（QEMU TCG microVM，无 Docker/WSL/admin，无盘、`-nic none`）：
  - **PASS 8/8 checks**：qemuRuntimeAvailable、fourMicroVmWorkersCompleted、boundedParallelismObserved、fourIndependentCommitsAndBranches、autoMergeQueueIntegratedFour、conflictResolved、mergedFilesPresent、primaryWorktreeUntouched；
  - mission `completed`、steps=4、maxConcurrent=2、4 个独立 branch/commit、4 分支全部 integrated、pending=0；
  - resolver 调用 1 次（`d:att_…:shared.txt`），integration `shared.txt=value=resolved-c+d`、`a.txt=from-a`、`b.txt=from-b`；主工作区仍 `shared.txt=value=base`，无 a/b 文件。
  - 报告：`evals/reports/m3-qemu-parallel-repair.{json,md}`。

## 仍未完成（M3 其他项）

- 本地小模型随包嵌入 + 真实推理；
- conflict mission 真实 driver 完成回写、HITL 自动通知/审批；
- 通用任务板/账本跨进程锁与租约协议；
- 另一台全新无缓存、无网络干净机器从 release zip 安装验收；
- M3 重启续跑综合验收、M3 验收报告与 `0.3.0-beta` 发布；
- 容器版仅使用确定性 guest shell 脚本（非 LLM），且微VM 内 worker 仍 root（隔离于无盘无网络 VM）；QEMU provisioning 在发布 zip 外仍需安装器分发。
