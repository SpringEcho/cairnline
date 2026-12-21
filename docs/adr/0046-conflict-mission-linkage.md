# ADR-0046：冲突 escalation ↔ conflict mission 关联持久化与解决回写（M3 第十五片）

> [English](0046-conflict-mission-linkage.en.md) | 中文

- 状态：Accepted；日期：2026-12-20；里程碑：M3 `0.3.0-alpha.0` 进行中

## 实现（MergeQueue）

- `conflictMissions`（按 itemId 索引）随 queueFile 持久化/重载，`status().conflictMissions` 暴露副本。
- `dispatchConflictTask` 创建/复用 conflict mission 时记录 `{missionId, taskId, escalationId, state:'draft'|'running', dispatchedAt?, resolvedAt:null}`；`conflictMissionFor(itemId)` 返回副本。
- resolver 完成 merge 或 `resolveEscalation` 人工标记时同步将该 item 的 conflictMission 标记 `state:'resolved'` 并写 `resolvedAt`（持久化）。
- 证据：`tests/conflict-task-dispatch.test.js` 4/4；全仓库测试 151/151。

## 未实现

- 仅记录/标记 state，不实际完成 MissionRuntime 的 conflict mission 任务（未 submit/evaluate mission attempt）；无自动驱动、HITL UI/审批；自包含容器后端/实际容器执行/adapter、本地小模型随包嵌入、插件自动 timer/多实例锁、任务板锁、完整并行修复端到端验收仍待做。
