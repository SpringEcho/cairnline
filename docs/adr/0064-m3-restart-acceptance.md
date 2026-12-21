# ADR-0064：M3 重启续跑综合验收 + M3 收口

> [English](0064-m3-restart-acceptance.en.md) | 中文

- 状态：Accepted；日期：2026-12-20；里程碑：M3 `0.3.0-beta`

## 重启续跑验收 `scripts/m3-restart-smoke.mjs`

流程（真实临时 git repo + 持久化 dataDir 文件）：

1. 进程 A：MissionRuntime(file=mission/events.jsonl) 创建 mission `m3-restart`、两个任务 a/b、arm/start；claim task a 生成 active attempt（leaseTtlMs=500），不 submit，模拟崩溃；同时 MergeQueue(queueFile) 已集成 seed 分支（integrated=1）。
2. 进程 B：从磁盘重开 MissionRuntime（events replay 出 active attempt）；`recoverOrphans({now+1000, missionId})` 回收过期 attempt → orphaned、任务回 ready；用 worktree worker 提交真实 git 分支，`MissionDriver.runParallel({mergeQueue})` 重试 task a/b（epoch 提升）并自动入队；queueFile 锁/reload 持久合并。
3. 进程 C：再次重开 MissionRuntime 与 MergeQueue，只读投影验证 completed 状态与 integrated 记录持久。

结果：**PASS 10/10 checks**（`evals/reports/m3-restart-resume.{json,md}`）：

- eventsPersistedBeforeRestart、restartReplayedActiveAttempt、expiredAttemptRecoveredOrphan（旧 attempt orphaned）、staleTaskRetriedWithNewEpoch（新 attempt epoch=2 settled）
- bothTasksDoneAfterResume、reopenedRuntimeCompleted
- mergeQueuePersistedAcrossProcesses（before integrated=1 → after integrated=3）、allBranchesMerged、filesInIntegration（a.txt=from-a、b.txt=from-b）、primaryWorktreeUntouched

边界：该综合脚本的 worker/evaluator 为确定性进程内适配器（真实 git worktree/commit + 真实持久文件）；真实 DSH headless 宿主强杀恢复由 ADR-0031 真实宿主 smoke 覆盖；真实 QEMU 容器 worker 执行由 ADR-0056/0060 smoke 覆盖。

## M3 收口状态（`0.3.0-beta`）

已完成并提交：M3 并行 DAG driver、worktree/MergeQueue/队列锁、CLI worker、容器探测/OCI adapter、supervisor 锁/自动恢复、ModelRouter/HttpModelAdapter、冲突 escalation/conflict mission/HITL dashboard/通知、QEMU microVM 真实容器后端 + 离线 bundle + release zip + worktree 往返 + 容器版并行修复验收、本地小模型真实推理、冲突 mission 真实驱动/HITL outbox/webhook、dataDir 通用实例锁 + 租约/fencing、重启续跑综合验收。

独立物理干净机器的安装验收尚未进行（已完成 release zip 构建、SHA-256、全新临时目录解压、解压目录真实 QEMU microVM smoke PASS 6/6）。其余已知边界：QEMU microVM 非 OCI/Docker 镜像；guest worker 仍 root（隔离于无盘/无网络/256MB microVM）；TinyStories-260K 是真实本地 GGUF 小模型但非指令跟随助手模型；M4 阶段已通过真实 DeepSeek chat + 百炼 embedding smoke（ADR-0074）；冲突 mission 完成不会自动代解 git 冲突（仍需真实 resolver/人工）；发布 zip 为 301MB 外置产物未提交 git。
