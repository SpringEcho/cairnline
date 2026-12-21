# ADR-0062：冲突 mission 真实驱动完成 + HITL 通知 outbox/webhook（M3 第二十六片）

> [English](0062-conflict-mission-driver-hitl-notifier.en.md) | 中文

- 状态：Accepted；日期：2026-12-20；里程碑：M3 `0.3.0-alpha.0`

## 实现

### `MergeQueue.driveConflictMission({runtime,itemId,worker,evaluator,maxSteps=200})`（`src/mission/worktree.js`）

- 校验 runtime/worker.run/evaluator.evaluate；
- 队列锁内 reload：找到 `conflictMissions[itemId]` 对应 mission；若 draft 则 `armMission` + `startMission`，置 `state:'running'`；若 running 继续；无 dispatch 返回 null；
- 调用真实 `MissionDriver.runUntilIdle(missionId,{worker,evaluator,maxSteps})`（claim→worker→submit→evaluator→recordEvaluation）；
- 锁内回写 `conflictMissions[itemId]`：`state=finalMission.status`、`missionUpdatedAt`、`completionAuthority:'mission-runtime'`；completed 时 `missionCompleted=true`、`missionCompletedAt`；
- 任务完成后通知：
  - `this.notifier.notify({type:'conflict_mission.completed',itemId,missionId,taskId,state})`（失败不影响任务完成）；
  - `onConflictMissionCompleted(event)` 回调；
- **仍不自动 resolve escalation**：resolved 状态只由真实 queue resolver 或人工 dashboard resolve 写入；任务完成与合并冲突解决保持独立权威，避免虚假完成。

### 通知器（`src/mission/notifier.js`，自 `src/index.js` 导出）

- `JsonlOutbox({file})`：`notify(event)` 追加 `{at,...event}` 到 JSONL outbox；`list()` 读取；
- `HttpNotifier({url,token?,timeoutMs=5000,fetchImpl=fetch})`：JSON POST webhook（可选 Bearer token），非 2xx 抛 `NOTIFY_FAILED`，AbortController 超时；
- `CompositeNotifier([...])`：顺序分发；`notify` 失败由上层按需隔离；
- `MergeQueue({notifier})`：`_openEscalation` 时发 `escalation.open`（Promise 失败隔离，不破坏队列状态）；`driveConflictMission` 完成时发 `conflict_mission.completed`。

## 证据

- `tests/conflict-mission-drive.test.js` **2/2**：
  1. drain 产生 escalation/item two → dispatch autoStart → `driveConflictMission` 真实驱动 FunctionWorker/Evaluator → mission completed、conflictMission.state='completed'、missionCompleted=true、escalationResolved=false、escalation 仍 open；outbox 含 `escalation.open` 与 `conflict_mission.completed`；重开 MergeQueue 持久化保留 completed；onConflictMissionCompleted 回调收到事件；
  2. `HttpNotifier` 本地 HTTP webhook 收到 JSON event 且 Bearer 正常（返回 204 → ok）；`NOTIFY_FAILED` 映射；无 dispatch 时 driveConflictMission 返回 null。

## 仍未完成

- 通用任务板/账本（MissionRuntime events/missions/ledger）跨进程实例单写者锁与正式租约协议；目前仍有 Queue/Supervisor 局部锁；
- 另一台全新无缓存、无网络干净机器从 release zip 安装验收；
- M3 重启续跑综合验收、M3 验收报告与 `0.3.0-beta` 发布；
- 冲突任务 worker 尚未与真实 resolver/集成 worktree 自动联动（当前 drive 只完成任务并通知，不代替 resolver 解决 git 冲突）；QEMU 容器 guest worker 仍 root；TinyStories 本地模型非指令跟随助手。
