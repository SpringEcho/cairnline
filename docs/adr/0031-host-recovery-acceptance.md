# ADR-0031：真实 DSH 宿主强杀恢复验收与 M2 收口

> [English](0031-host-recovery-acceptance.en.md) | 中文

- 状态：Accepted
- 日期：2026-12-20
- 里程碑：M2 收口（G1–G4 之后补齐真实 Host 强杀恢复退出验收）

## 实现：插件启动自动恢复

- `config.mission.autoRecoverOnStart` 默认 `true`。
- 插件 `apply` 在构造 `MissionRuntime` 后、注册工具/拦截器前调用 `missionRuntime.recoverOrphans({ now: Date.now() })`：
  - 只回收 lease 已过期的 active attempt（`attempt.orphaned` reason `lease-expired`，task 回 ready 或耗尽 failed，关联未知 effect 按 ADR-0017 处理）；未过期租约不受影响；
  - 异常被捕获，不影响插件加载；
  - 设置 `mission.autoRecoverOnStart:false` 可关闭，交给显式 `recover`/`MissionSupervisor.tick`。
- 证据：`tests/startup-recovery.test.js` 2/2（默认开启时 apply 后出现 attempt.orphaned + task.ready；关闭时保持 active）。

## 验收仪器：`scripts/m2-recovery-smoke.mjs`

- 创建临时 `DSH_HOME`/profile（`--from-default-profile headless`）并用真实 `dsh plugin add` 安装本地 `@cairnline/bundle`；从不触碰用户 profile/DSH_HOME。
- 启动真实 DSH headless 子进程 + 回环脚本化 Messages provider（确定性，不需要 API key；不是真实 API provider）。
- Provider 按请求历史中**已执行的工具结果标记**选择下一步，因此 DSH 自动会话标题等辅助 LLM 请求不会消耗脚本步骤。
- 第一阶段（Host #1）真实模型循环发出并由 DSH 执行 `cairnline_workflow`：create → plan → arm → start → claim（ttlMs 800，worker-session-1）→ 下一次 LLM 请求挂起；仪器确认 mission events 含 `mission.started` 与 `attempt.started` 后对子进程 `SIGKILL`（exit signal SIGKILL）。
- 等待 1200ms 让租约过期；第二阶段启动新的 DSH Host 子进程（新 session）：插件 `apply` 的 `autoRecoverOnStart` **在任何 workflow 工具调用之前**自动把过期 attempt 标记 orphaned；随后脚本仅调用 claim（epoch 2，worker-session-2）→ submit（带 recoveredAfterHostKill output 与 handoff）→ evaluate（pass，evidence `sha256:aaa…`，evaluatorId mock-evaluator）→ status → 最终文本退出。
- 仪器记录并断言 9 项：host1Killed、preRestartActive、host2Completed、orphanRecovered、secondEpochClaimed、missionCompleted、taskDone（pass 评估推导，无单独 task.done 事件）、evaluationPassedWithEvidence、realWorkflowCalls。

## 验收结果（2026-12-20 本地运行）

- 报告：`evals/reports/m2-host-recovery.json` / `.md`；DSH 0.3.0-rc.2、Node v26.15.0、结果 **PASS（9/9 checks）**。
- Host #1 pid 27284：`SIGKILL`，exit/signal 记录为被强杀；强杀前 mission events 6 条，含 `mission.started`/`attempt.started`，无 `mission.completed`。
- Host #2：exit 0；mission events 13 条；`attempt.orphaned`（reason `lease-expired`）；两次 claim 为 `1:worker-session-1:mock-worker-1`、`2:worker-session-2:mock-worker-2`；`mission.completed`、task pass、evaluation `pass` 且 evidenceCount 1。
- 假完成率度量：`completedTasks=1`、`passWithEvidence=1`、`passWithoutEvidence=0`、`falseCompletionRate=0`。

## 范围与遗留

- 这是**真实 DSH headless 宿主进程 + 真实 Cairnline bundle 加载 + 真实 DSH 工具执行**的强杀恢复验收；LLM 是确定性回环脚本 provider，不是真实 API provider，不度量模型质量。G3 的真实 provider A/B 门禁证据仍见 ADR-0014/0015。
- Startup auto-recovery 只回收**过期**租约；未过期租约需等待过期或由 `MissionSupervisor.tick` 驱动。`MissionSupervisor` 定时器仍不自动启动（由宿主/调用方触发）；多实例单写者锁仍未实现。
- 结构化 compaction 摘要后端（ADR-0029）尚未注册为 DSH `CompactionEngine` seam；看板（ADR-0030）尚未嵌入 DSH Web client slot；二者是 M2 交付的独立后端/本地只读服务，接入真实宿主 seam/slot 属后续版本。
- M2 收口口径：ADR-0010 G1–G4 已按各自声明范围通过（ADR-0013/0014/0015），Mission Runtime 切片 ADR-0016–0030 已交付并有测试/夹具证据，真实 Host 强杀恢复、假完成率与证据要求由本 ADR 验收；版本自 `0.1.1-alpha.0` 升至 **`0.2.0-alpha.0`**。完整 M2 汇总见 `docs/m2-acceptance.md`。
