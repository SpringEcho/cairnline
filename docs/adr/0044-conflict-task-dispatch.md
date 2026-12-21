# ADR-0044：将冲突 escalation 物化为 draft Mission（M3 第十三片）

> [English](0044-conflict-task-dispatch.en.md) | 中文

- 状态：Accepted；日期：2026-12-20；里程碑：M3 `0.3.0-alpha.0` 进行中

## 实现（`MergeQueue.dispatchConflictTask({runtime, itemId, missionIdPrefix='conflict'})`）

- 要求 runtime 具备 createMission/getMission；对 open escalation 的 `conflictTaskFor(itemId)` 描述符：
  - missionId = `<prefix>-<itemId>`；已存在则返回 `{missionId, taskId, descriptor, created:false}`，不重复创建；
  - 否则 `runtime.createMission({id,goal:descriptor.goal,createdBy:'merge-queue'})` + `runtime.acceptPlan(missionId,{tasks:[{id:descriptor.id,goal,maxAttempts:descriptor.maxAttempts}]})`，返回 `created:true`；
  - mission 保持 `draft`、任务 `pending`，**不自动 arm/start**（需人工/operator 审批启动）；无 open escalation（missing 或已解决）返回 null。
- 证据：`tests/conflict-task-dispatch.test.js` 2/2；`evals/suites/m3-conflict-task-dispatch.mjs` 2/2 → `evals/reports/m3-conflict-task-dispatch.{json,md}`；全仓库测试 149/149。

## 未实现

- 不自动启动/调度该 conflict mission，不自动通知 HITL UI/审批；未把 escalation 与 `resolveEscalation` 完成回写连接到 mission 完成；
- 自包含容器后端/实际容器执行/adapter、本地小模型随包嵌入、插件自动 supervisor timer/多实例锁、任务板跨进程锁、完整并行修复端到端验收仍待做。
