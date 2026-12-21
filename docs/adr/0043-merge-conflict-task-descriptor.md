# ADR-0043：冲突解决任务描述符 + escalation 通知回调（M3 第十二片）

> [English](0043-merge-conflict-task-descriptor.en.md) | 中文

- 状态：Accepted；日期：2026-12-20；里程碑：M3 `0.3.0-alpha.0` 进行中

## 实现

- `MergeQueue({..., onEscalation?})`：新建 open escalation 时调用一次 `onEscalation({...entry})`；同一 open escalation 复用/更新 conflicts 不重复通知；回调抛错被捕获，不影响冲突处理与队列状态。
- `MergeQueue.conflictTaskFor(itemId)`：对 open escalation 返回受限冲突解决任务描述符：
  `{id:'conflict-task:<itemId>', kind:'conflict-resolution', goal:'Resolve merge conflict for <itemId> on <files>', conflicts, ref, taskId, attemptId, maxAttempts:2, allowedActions:['read','edit','test'], escalationId}`；无 open escalation 返回 null；resolver 完成 merge 后返回 null。
- 证据：`tests/escalation-task.test.js` 2/2；`evals/suites/m3-escalation-task.mjs` 2/2 → `evals/reports/m3-escalation-task.{json,md}`；全仓库测试 147/147。

## 未实现

- 尚未自动把 conflictTaskFor 返回的描述符提交到 MissionRuntime/调度器或派发 HITL UI/审批；通知仅本地回调；
- 自包含容器后端/实际容器执行/adapter、本地小模型随包嵌入、插件自动 supervisor timer/多实例锁、任务板跨进程锁、完整并行修复端到端验收仍待做。
