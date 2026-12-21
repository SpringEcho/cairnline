# ADR-0039：MissionSupervisor tick 集成周期 worktree 清理（M3 第八片）

> [English](0039-supervisor-periodic-worktree-prune.en.md) | 中文

- 状态：Accepted；日期：2026-12-20；里程碑：M3 `0.3.0-alpha.0` 进行中

## 实现

- `MissionSupervisor({runtime, ..., worktreeManager?, worktreeMaxAgeMs=0, deleteWorktreeBranches=true})`。
- `tick()` 在 `recoverOrphans({now})` 之后、若提供 `worktreeManager`：
  - activeIds = runtime 当前 status==='active' 的 attempt ids（已回收的过期 attempt 不再保护）；
  - 调用 `worktreeManager.pruneStale({activeIds, now, maxAgeMs: worktreeMaxAgeMs, deleteBranches: deleteWorktreeBranches})`；
  - 返回新增 `prunedWorktrees: {removed, kept, removedIds, keptItems}`；未提供 manager 时为 null。
- 不触碰主 checkout / integration worktree（由 pruneStale 保证）；不改变 mission 状态或 driver 结果。
- 证据：`tests/supervisor-prune.test.js` 3/3；`evals/suites/m3-supervisor-prune.mjs` 3/3 → `evals/reports/m3-supervisor-prune.{json,md}`；全仓库测试 135/135。

## 未实现

- 插件/host 自动定时启动 supervisor timer 与多实例锁仍无；自包含容器运行时/实际执行/adapter、本地小模型+外部 API、冲突任务/HITL 自动编排、通用任务板跨进程锁仍待做。
