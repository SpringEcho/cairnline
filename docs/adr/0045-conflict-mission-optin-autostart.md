# ADR-0045：冲突 mission 显式 opt-in 自动启动（M3 第十四片）

> [English](0045-conflict-mission-optin-autostart.en.md) | 中文

- 状态：Accepted；日期：2026-12-20；里程碑：M3 `0.3.0-alpha.0` 进行中
- `MergeQueue.dispatchConflictTask({runtime,itemId,missionIdPrefix,autoStart=false})`：默认保持 draft；`autoStart:true` 时在 acceptPlan 后按当前 CAS revision `armMission` + `startMission`，返回 `started:true`，任务变 ready；已存在的 mission 不重复启动（`started:false`）。
- 证据：`tests/conflict-task-dispatch.test.js` 3/3；全仓库测试 150/150。
- 未实现：自动驱动该 conflict mission（需 supervisor/driver 配合）、HITL UI/审批、resolver 完成回写 mission；自包含容器后端、本地小模型随包嵌入、插件自动 timer/多实例锁、任务板锁、完整并行修复端到端验收。
