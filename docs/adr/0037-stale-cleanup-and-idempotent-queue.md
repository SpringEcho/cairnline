# ADR-0037：过期 worktree/分支清理 + MergeQueue 幂等入队（M3 第六片）

> [English](0037-stale-cleanup-and-idempotent-queue.en.md) | 中文

- 状态：Accepted；日期：2026-12-20；里程碑：M3 `0.3.0-alpha.0` 进行中

## 实现

- `WorktreeManager.pruneStale({activeIds=[], now=Date.now(), maxAgeMs=0, deleteBranches=true})`：
  - 仅检查 `worktreeDir` 下的 worker worktree（路径 `path.resolve` 归一化，避免 Windows 盘符斜杠差异）；永不触碰主 checkout 或 `worktreeDir/integration`；
  - `attemptId = basename(path)`；`activeIds` 中的永远保留（reason `active`）；`now - mtime < maxAgeMs` 的保留（reason `young`）；
  - 移除过期 worktree（force + prune）；若 `deleteBranches` 且分支为 `cairnline/wt-*`，删除本地分支；
  - 返回 `{removed:[{attemptId,path,branch}], kept:[{attemptId,reason}], checked}`。
- `MergeQueue.enqueue(item)` 幂等：若相同 `id` 已在 pending 队列或 integrated 列表，直接返回既有条目，不重复追加/重复合并。
- 证据：`tests/stale-worktree-cleanup.test.js` 3/3；`evals/suites/m3-stale-cleanup.mjs` 3/3 → `evals/reports/m3-stale-cleanup.{json,md}`；全仓库测试 128/128。

## 未实现

- 多进程 queueFile 单写者锁/并发 enqueue 原子合并；跨进程任务板租约锁；
- 自包含容器运行时随包交付/实际容器执行/容器 adapter；本地小模型嵌入+外部 API；冲突任务/HITL 自动编排；自动定期 prune 调度。
