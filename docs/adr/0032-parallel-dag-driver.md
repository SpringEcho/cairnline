# ADR-0032：并行 DAG MissionDriver（M3 第一片）

> [English](0032-parallel-dag-driver.en.md) | 中文

- 状态：Accepted
- 日期：2026-12-20
- 里程碑：M3 进行中（`0.3.0-alpha.0`；M2 已在 `0.2.0-alpha.0` 按声明范围收口）

## 背景

MissionRuntime 已支持任务依赖（`deps`、环/未知依赖校验、`_refreshReadyTasks`），但 `MissionDriver.runUntilIdle` 一次只跑一个 ready 任务，无法验证 M3 退出标准的“N 工人并行执行”。本 ADR 增加有界并发的 `runParallel`。

## 实现（`src/mission/driver.js`）

- `MissionDriver.runParallel(missionId, {worker, evaluator, concurrency=4, maxSteps=200})`（async）：
  - 复用 MissionRuntime 的依赖门控：只领取 `status === 'ready'` 的任务（依赖全部 done 才 ready）；一条 pipeline 完成/失败后重新扫描 ready，自动解锁下游任务。
  - 每条 pipeline 与串行版相同的权威流程：`claimTask`（epoch/租约）→ `worker.run` → `submitAttempt` → `evaluator.evaluate` → `recordEvaluation`；不绕过 runtime 状态机。
  - 有界并发：最多 `concurrency` 条 active pipeline；每完成一条立即补位；`maxConcurrent` 为观测到的峰值。
  - 每条任务独立 `sessionId`：`worker.sessionId` 可为函数（接收 `{missionId, task, runtime}`）或静态值；parallel 场景通常用函数按 task 返回独立 session；`worker.workerIdFor` 可选按任务给 workerId（默认 `worker.id`）。
  - Worker 抛错：`classification === 'permanent'` → failAttempt retryable=false；否则 retryable=true（epoch 递增重试）；失败/重试不取消兄弟 pipeline；单条 pipeline 内部错误被捕获记入 `trace`/`driverErrors`，不让整个 `runParallel` reject。
  - Evaluator 抛错 → 记为 fail evaluation 并按重试规则处理（与串行一致）。
  - `maxSteps` 限制发放的 claim 次数；达到后等待已在飞的 pipeline 收尾，返回 `maxStepsReached`，未启动的 ready 任务保持 ready。
  - 返回 `{missionId,status,steps,workerRuns,evaluations,retries,workerErrors,evaluatorErrors,driverErrors,maxConcurrent,concurrency,maxStepsReached,mission,trace}`。
- `MissionSupervisor.tick` 仍使用串行 `driver.runUntilIdle`；按 mission 并发驱动/与 supervisor 集成属后续。

## 证据

- `tests/parallel-driver.test.js`（4/4）：
  1. 菱形 DAG（a→b,c→d）concurrency=2：b/c 时间重叠、d 在两个父任务都完成后开始、`maxConcurrent=2`、4 个 attempt settled 且 session 各自独立；
  2. 6 个独立任务 concurrency=2：观察到的 worker 重叠峰值 peak=2，全部完成；
  3. 可重试失败：flaky 第 1 次失败（failed epoch1）后第 2 epoch 成功（settled epoch2），兄弟 steady 任务 done，mission completed；
  4. 永久失败 resolves 为 mission failed（workerErrors=1、driverErrors=0）；maxSteps=1 时仅领取 1 个任务，3 个保持 ready，`maxStepsReached=true`。
- `evals/suites/m3-parallel-driver.mjs` → `evals/reports/m3-parallel-driver.{json,md}`（4/4）。
- 全仓库测试 **110/110**（原 106 + 本 ADR 4）；其它 eval 套件保持通过。

## 明确未实现 / 后续 M3 切片

- 每个工人独立工作区（worktree/容器）尚未接入 `runParallel`；当前所有 pipeline 共享 runtime 工作目录语义，仍需 worktree 隔离 + 合并队列/冲突任务；
- 任务板状态目前是 runtime 内部任务状态；跨进程持久任务板租约/围栏已有 attempt 级基础，但多 Host 调度/单写者锁未实现；
- 本地小模型嵌入 + 外部 API、首批非 DSH worker adapter（ACP/CLI/容器）未实现；
- M3 退出标准的容器后端随安装目录自包含交付、N 工人独立工作区并行修复夹具、冲突可解、过期工人被拒的端到端验收仍待完成。
