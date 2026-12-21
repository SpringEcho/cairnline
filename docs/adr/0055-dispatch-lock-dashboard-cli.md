# ADR-0055：冲突任务派发纳入队列锁 + Dashboard CLI 挂载 MergeQueue（M3 P1 一致性续修）

> [English](0055-dispatch-lock-dashboard-cli.en.md) | 中文

- 状态：Accepted；日期：2026-12-20；里程碑：M3 `0.3.0-alpha.0` 进行中

## 实现

1. **`MergeQueue.dispatchConflictTask` 纳入 queueFile 锁**
   - 公开方法先用 `_withSyncLock` 获取队列锁并 reload 最新 state，再调用 `_dispatchConflictTaskUnlocked`；与 enqueue/processNext/resolveEscalation 共用同一把文件锁，避免并发覆盖 conflictMissions/queue。
   - 锁被占用超时抛 `QUEUE_LOCKED`，不创建 MissionRuntime mission；释放后重试成功。
   - 证据：`tests/conflict-task-dispatch.test.js` 5/5（新增：持锁时 dispatch 抛 QUEUE_LOCKED 且 listMissions=0；释放后创建 conflict-two）。
2. **`scripts/dashboard.mjs` 自动挂载 MergeQueue**
   - 新增参数 `--merge-queue-file`（默认 `<dataDir>/merge-queue.json`）、`--repo-dir`（默认 dataDir）、`--worktree-dir`（默认 `<dataDir>/worktrees`）、`--target-branch`（默认 `cairnline/integration`）。
   - 启动时构造 MergeQueue 并传入 `createDashboardServer`；HTML 的 HITL form 内嵌随机 token；resolve POST 走 token/Origin/CSRF 校验 + 队列锁。

## 仍未解决

- 自包含容器后端/真实执行仍是 M3 硬阻塞；通用任务板/账本锁、本地小模型嵌入、真实 conflict mission 驱动仍待做。
