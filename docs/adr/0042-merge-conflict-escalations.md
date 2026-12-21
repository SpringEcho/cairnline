# ADR-0042：MergeQueue 冲突升级/HITL 记录（M3 第十一片）

> [English](0042-merge-conflict-escalations.en.md) | 中文

- 状态：Accepted；日期：2026-12-20；里程碑：M3 `0.3.0-alpha.0` 进行中

## 实现

- `MergeQueue` 新增持久化 `escalations`（queueFile 中保存，构造/`_reload` 恢复）。
- 未解决冲突（无 resolver 或 resolver 返回 false/抛错）时调用 `_openEscalation(item, conflicts)`：
  - 同 item.id 的 open escalation 复用/更新 conflicts；否则新增 `{id:'esc:<itemId>', itemId, ref, taskId, attemptId, conflicts, status:'open', createdAt, resolvedBy:null, note:'', resolvedAt:null}`；
  - conflict 结果附带 `escalation` 副本。
- resolver 成功完成 merge commit 时自动 `resolveEscalation(item.id,{resolvedBy:'resolver', note:'conflicts resolved by resolver'})`（记录 resolvedAt）。
- API：`escalationsList()` 返回副本；`resolveEscalation(itemId,{resolvedBy='human', note='', at=Date.now()})` 标记队首/匹配 open escalation resolved，返回副本，无匹配返回 null；`status().escalations` 同样包含。
- 证据：`tests/merge-escalation.test.js` 3/3；`evals/suites/m3-merge-escalation.mjs` 3/3 → `evals/reports/m3-merge-escalation.{json,md}`；全仓库测试 145/145。

## 未实现

- 无自动创建冲突解决任务或 HITL UI/审批流；escalation 只记录，不驱动 MissionRuntime 任务或通知；
- 自包含容器后端/实际容器执行/adapter、本地小模型随包嵌入、插件自动 supervisor timer/多实例锁、任务板跨进程锁、完整并行修复端到端验收。
