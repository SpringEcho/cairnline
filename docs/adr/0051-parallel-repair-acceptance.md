# ADR-0051：M3 并行修复端到端验收夹具（worktree + MergeQueue + 冲突解决 + 过期工人拒绝）

> [English](0051-parallel-repair-acceptance.en.md) | 中文

- 状态：Accepted；日期：2026-12-20；里程碑：M3 `0.3.0-alpha.0`（验收项推进；`0.3.0-beta` 仍需自包含容器后端）

## 验收仪器：`scripts/m3-parallel-repair-smoke.mjs`

- 临时真实 git 仓库（main 初始提交，shared.txt/base.txt）+ 临时 worktree/integration 根目录；不触碰用户仓库。
- **并行修复 mission**（MissionRuntime + MissionDriver.runParallel concurrency=2）：
  - 4 个任务：a 写 a.txt、b 写 b.txt、c/d 都修改 shared.txt（制造真实冲突）；
  - 每个 worker 在自己的 attempt worktree/branch 写文件并 commit，输出 `{branch,commit}`；
  - evaluator 为 pass 且带 evidence hash；
  - runParallel 在所有 pipeline 收尾后自动把 4 个分支入 MergeQueue 并 drain；c/d 冲突由 `resolveMergeConflict` 编辑 `shared.txt` 为 `value=resolved-c+d`，队列自动完成 merge commit；
  - 断言 mission completed、4 tasks done、maxConcurrent=2、4 个独立 worktree/branch/commit、4 个分支 all merged、pending=0、conflict 被检测并只调用 resolver 1 次、escalations 全部 resolved、integration 含 a/b/resolved shared、主工作区仍 base 且无 a/b。
- **过期工人拒绝**（独立 stale-demo mission）：
  - old-worker claim stale-task（ttlMs=100），时钟前进 250ms → recoverOrphans 回收 1 个 attempt（orphaned）；
  - 旧 worker 用旧 epoch/attempt submit → 抛 `ATTEMPT_NOT_ACTIVE` 被拒；
  - new-worker 以 epoch 2 claim → submit → evaluate pass → mission completed；attempts 状态 orphaned→settled。
- 输出 `evals/reports/m3-parallel-repair.{json,md}`；本次本地运行 **PASS 10/10 checks**：parallelMissionCompleted、fourTasksDone、boundedParallelismObserved、fourIndependentWorktreesAndBranches、fourBranchesIntegrated、conflictWasDetectedAndResolved、mergedFilesPresent、primaryWorktreeUntouched、staleWorkerRejected、newEpochCompletedAfterFencing。

## 范围

- 真实 git worktree/merge commit + 真实 MissionRuntime/MissionDriver/MergeQueue 代码路径；worker/evaluator 是进程内确定性函数（无 LLM/网络）。
- 这是 M3 退出标准中“并行修复夹具（N 工人独立工作区、冲突可解、过期工人被拒）”的确定性验收证据；**不替代**自包含容器后端/无全局 Docker 干净机器验收，也非真实容器执行或真实模型端到端。
- M3 仍缺：自包含容器后端、实际容器 worker adapter、本地小模型随包嵌入/推理、真实驱动 conflict mission/HITL UI、通用任务板跨进程锁；因此不发布 `0.3.0-beta`。
