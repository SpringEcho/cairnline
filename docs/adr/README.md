# 架构决策记录（ADR）

> [English](README.en.md) | 中文

本目录记录 Cairnline 已定案的架构决策。设计真源见 [`../DESIGN.md`](../DESIGN.md)；ADR 记录"为什么这样定"以及被否决的选项。

| 编号 | 标题 | 状态 |
|---|---|---|
| [0001](0001-adopt-design-and-name.md) | 采纳本设计并定名 Cairnline | Accepted |
| [0002](0002-local-storage.md) | 本地存储：JSON 事件日志为真源 + SQLite 派生投影 | Accepted |
| [0003](0003-embeddings.md) | 向量检索：内置本地小模型 + 外部 API 适配器 | Accepted |
| [0004](0004-container-isolation.md) | 隔离：M3 容器后端必选，强隔离随安装目录交付 | Accepted |
| [0005](0005-evaluator-and-budget.md) | 评估器默认模型分离；执行/评估双子账户预算 | Accepted |
| [0006](0006-heterogeneous-workers.md) | 异构工人：一等支持非 DSH agent 后端 | Accepted |
| [0007](0007-workflow-engine.md) | 编排引擎：自研最小持久状态机 | Accepted |
| [0008](0008-capability-manifest.md) | 能力清单与委派衰减 | Accepted |
| [0009](0009-m11-budget-rollup-and-emergency-limits.md) | M1.1 预算应急限额、aux 子账户上卷与口径校正 | Accepted |
| [0010](0010-m1-closure-and-m2-gates.md) | M1 收口为 M1.1 可用版；剩余退出项转为 M2 门禁 | Accepted |
| [0011](0011-budget-advisory-by-default.md) | 预算默认改为 advisory（只记账不硬拦），硬上限 opt-in | Accepted |
| [0012](0012-token-calibration.md) | 按路由+用途的自适应 token 估算校准（G2 证据） | Accepted |
| [0013](0013-m2-gate-decisions-and-g3-baseline.md) | M2 G1/G2 按 A 口径通过；G3 真实 A/B 基线 | Accepted |
| [0014](0014-g4-official-pricing-and-mission-parent.md) | G4 官方价目表、G3 正式成本报告与 mission 父账户 | Accepted |
| [0015](0015-g3-closure-and-g4-mission-coordinator.md) | G3 残余指标补齐与 G4 mission 父账户接入 | Accepted |
| [0016](0016-mission-runtime-first-slice.md) | M2 Mission Runtime 第一片：持久任务状态机、评估与恢复 | Accepted |
| [0017](0017-effect-ledger-and-mission-driver.md) | Effect Ledger 与 MissionDriver（可插拔 worker/evaluator 节点） | Accepted |
| [0018](0018-artifacts-and-structured-handoff.md) | 内容寻址工件库与结构化 Handoff | Accepted |
| [0019](0019-dsh-subagent-adapters.md) | DSH Subagent Worker/Evaluator 适配器 | Accepted |
| [0020](0020-workspace-git-verification-and-artifact-gc.md) | workspaceCommit Git 校验与 ArtifactStore 保留策略/GC | Accepted |
| [0021](0021-automatic-tool-effect-interception.md) | 自动工具→EffectLedger 拦截与 attempt 会话绑定 | Accepted |
| [0022](0022-plugin-workflow-and-live-effect-wiring.md) | 插件级 MissionRuntime 接线、cairnline_workflow 与 live tools/execute 拦截 | Accepted |
| [0023](0023-mission-role-budget-subaccounts.md) | Mission 执行/评估角色子账户预算保护（opt-in） | Accepted |
| [0024](0024-budget-exhaustion-blocks-mission.md) | 预算耗尽自动阻塞 Mission（evaluator-budget-exhausted / budget-exhausted） | Accepted |
| [0025](0025-mission-supervisor.md) | MissionSupervisor 调度 tick（orphan 恢复、预算恢复自动 resume、可选驱动） | Accepted |
| [0026](0026-workflow-authorization.md) | cairnline_workflow 工具授权策略（角色化 action ACL，opt-in） | Accepted |
| [0027](0027-evaluator-readonly-tool-isolation.md) | 评估器只读工具隔离（role-based deny set + 动态刷新） | Accepted |
| [0028](0028-artifact-pinning.md) | ArtifactStore 引用钉住与 pin-aware GC | Accepted |
| [0029](0029-structured-compaction-digest.md) | 结构化 Compaction 摘要后端（确定性、预算受限） | Accepted |
| [0030](0030-basic-dashboard.md) | 基础看板（只读本地 Dashboard + CLI） | Accepted |
| [0031](0031-host-recovery-acceptance.md) | 真实 DSH 宿主强杀恢复验收与 M2 收口 | Accepted |
| [0032](0032-parallel-dag-driver.md) | 并行 DAG MissionDriver（M3 第一片） | Accepted |
| [0033](0033-worktree-merge-queue.md) | worktree 工人隔离 + MergeQueue 串行集成（M3 第二片） | Accepted |
| [0034](0034-durable-merge-queue-auto-wiring.md) | MergeQueue 持久化 + 并行 Driver 自动入队（M3 第三片） | Accepted |
| [0035](0035-cli-worker-adapter.md) | CliWorkerAdapter 非 DSH 外部 CLI worker（M3 第四片） | Accepted |
| [0036](0036-container-backend-probe.md) | 容器后端能力探测与显式 blocked 语义（M3 第五片） | Accepted |
| [0037](0037-stale-cleanup-and-idempotent-queue.md) | 过期 worktree/分支清理 + MergeQueue 幂等入队（M3 第六片） | Accepted |
| [0038](0038-merge-queue-file-lock.md) | MergeQueue 跨进程单写者锁 + 锁内重载（M3 第七片） | Accepted |
| [0039](0039-supervisor-periodic-worktree-prune.md) | MissionSupervisor tick 集成周期 worktree 清理（M3 第八片） | Accepted |
| [0040](0040-model-router.md) | 本地/外部模型路由基础（M3 第九片） | Accepted |
| [0041](0041-http-model-client.md) | HTTP 模型客户端（本地/外部 OpenAI 兼容路由，M3 第十片） | Accepted |
| [0042](0042-merge-conflict-escalations.md) | MergeQueue 冲突升级/HITL 记录（M3 第十一片） | Accepted |
| [0043](0043-merge-conflict-task-descriptor.md) | 冲突解决任务描述符 + escalation 通知回调（M3 第十二片） | Accepted |
| [0044](0044-conflict-task-dispatch.md) | 将冲突 escalation 物化为 draft Mission（M3 第十三片） | Accepted |
| [0045](0045-conflict-mission-optin-autostart.md) | 冲突 mission 显式 opt-in 自动启动（M3 第十四片） | Accepted |
| [0046](0046-conflict-mission-linkage.md) | 冲突 escalation ↔ conflict mission 关联持久化与解决回写（M3 第十五片） | Accepted |
| [0047](0047-plugin-supervisor-autostart.md) | 插件 opt-in supervisor 自动定时器 + 生命周期释放（M3 第十六片） | Accepted |
| [0048](0048-supervisor-single-writer-lock.md) | MissionSupervisor 多实例单写者锁（M3 第十七片） | Accepted |
| [0049](0049-supervisor-stale-lock-recovery.md) | Supervisor 锁陈旧目录回收（M3 第十八片） | Accepted |
| [0050](0050-supervisor-lock-heartbeat.md) | Supervisor 锁心跳刷新（M3 第十九片） | Accepted |
| [0051](0051-parallel-repair-acceptance.md) | M3 并行修复端到端验收夹具（worktree+MergeQueue+冲突解决+过期工人拒绝） | Accepted |
| [0052](0052-container-worker-adapter.md) | 容器 worker adapter + 严格 blocked 执行路径（M3 第二十片） | Accepted（自包含运行时交付仍阻塞） |
| [0053](0053-dashboard-hitl-escalations.md) | Dashboard HITL 冲突升级视图 + 人工解决表单/端点（M3 第二十一片） | Accepted（已由 ADR-0054 加固） |
| [0054](0054-security-consistency-hardening.md) | M3 P0 安全与一致性止血批次（CLI env 白名单、Dashboard CSRF/token、容器参数、状态语义、热重载 orphan） | Accepted |
| [0055](0055-dispatch-lock-dashboard-cli.md) | 冲突任务派发纳入队列锁 + Dashboard CLI 挂载 MergeQueue（M3 P1 一致性续修） | Accepted |
| [0056](0056-qemu-microvm-container-backend.md) | 自包含 QEMU microVM 容器后端（M3 第二十二片，真实执行 PASS） | Accepted（离线安装包打包仍待收口） |
| [0057](0057-qemu-offline-runtime-bundle.md) | QEMU 离线运行时 bundle + 校验（M3 容器交付收口第一步） | Accepted |
| [0058](0058-qemu-release-zip-artifact.md) | QEMU 运行时离线发布 zip 产物 + 解压后 smoke（M3 容器交付收口） | Accepted |
| [0059](0059-qemu-worktree-roundtrip.md) | QEMU microVM worktree 快照输入 + guest 文件回传（M3 容器工作区闭环） | Accepted |
| [0060](0060-container-parallel-repair-acceptance.md) | QEMU microVM 容器版并行修复端到端验收（M3 退出标准） | Accepted |
| [0061](0061-local-small-model-runtime.md) | 本地小模型运行时适配 + 真实 CPU 推理 smoke（M3 本地模型） | Accepted |
| [0062](0062-conflict-mission-driver-hitl-notifier.md) | 冲突 mission 真实驱动完成 + HITL 通知 outbox/webhook | Accepted |
| [0063](0063-general-instance-lock.md) | dataDir 通用单写者实例锁 + 租约/fencing | Accepted |
| [0064](0064-m3-restart-acceptance.md) | M3 重启续跑综合验收 + M3 收口 | Accepted |
| [0065](0065-qemu-runtime-install-wiring.md) | QEMU runtime 安装接入插件默认隔离路径 + 离线安装器 | Accepted |
| [0066](0066-clean-room-install-acceptance.md) | 干净环境离线安装验收（release zip → 默认 runtime → 真实 QEMU smoke） | Accepted（同物理机 clean-room） |
| [0067](0067-external-api-adapter-acceptance.md) | 外部 API 适配路径验收（真实 HTTP loopback，非 fetch mock） | Accepted（真实第三方 provider 无 key 未调用） |
| [0068](0068-memory-service-local.md) | M4 Memory Service seam + 本地混合召回 + 敏感拒绝/审计 | Accepted |
| [0069](0069-failure-proposal-pipeline.md) | M4 失败→提案流水线（人工评审，不自动生效） | Accepted |
| [0070](0070-eval-regression-gate.md) | M4 评测回归门禁（基线对比 + 阈值 fail-closed） | Accepted |
| [0071](0071-tiered-model-routing-degradation.md) | M4 模型分层路由与预算感知降级 | Accepted |
| [0072](0072-memcore-bridge-driver-failure-hook.md) | memcore 只读导出桥 + MissionDriver 自动失败捕获 hook | Accepted |
| [0073](0073-neural-local-embedding.md) | M4 默认本地神经嵌入模型（multilingual-e5-small INT8 ONNX） | Accepted |
| [0074](0074-real-external-provider-smoke.md) | 真实外部 provider smoke：DeepSeek chat + 阿里云百炼 embedding | Accepted（真实调用 PASS） |
| [0075](0075-sqlite-fts5-memory-index.md) | SQLite FTS5 记忆索引 + 混合召回 | Accepted |
| [0076](0076-memory-tools-memcore-query-regression-cli.md) | M4 工具注册、memcore 反向查询与回归门禁 CI 接入 | Accepted |
| [0077](0077-product-path-routing-compaction-dashboard.md) | TieredModelRouter/容器状态/compaction/dashboard 接入产品工具路径 | Accepted |

## 新增 ADR

1. 复制 [`template.md`](template.md) 为 `NNNN-kebab-case-title.md`（编号递增）。
2. 状态取值：Proposed / Accepted / Superseded by NNNN / Deprecated。
3. 会改变公共接口、默认策略或安全边界的提案先开 RFC issue，再以 ADR 记录结论。
4. 被取代的 ADR 不删除，只改状态并链接到新 ADR。
| [0081](0081-benchmark-stage3-gate-baseline.md) | 阶段 3：冻结基准基线、回归门禁与 Nightly 真实 provider 评测 | Accepted |
| [0082](0082-stage3-real-provider-ab-cost-thresholds.md) | 阶段 3 — 真实 provider 任务级 A/B（并行冲突 / 重启续跑）与成本、输出 token 门禁 | Accepted |
| [0083](0083-default-surface-overhead-reduction.md) | 默认工具面减负（新增 `lean` 默认档） | Accepted |
| [0084](0084-fencing-enforcement-instance-lock.md) | Fencing 强制校验与裸打开 runtime 的实例锁覆盖 | Accepted |
| [0085](0085-review-ui-proposal-materialization.md) | 审核 UI（proposals / memory pending_review）与 accepted 提案落地自动化（人工触发、永不自动 apply） | Accepted |
| [0086](0086-security-policy-real-ab.md) | security-policy 真实 provider 任务级 A/B（M4 stage-4） | Accepted |
| [0087](0087-long-context-real-ab.md) | 阶段 4 — long-context / compaction 真实 provider 任务级 A/B（pilot） | Accepted |
| [0088](0088-proposal-pr-changeset.md) | accepted 提案 → PR 级变更集（隔离暂存仓库 + 分支/提交 + 补丁 + PR 正文，永不自动 push/apply） | Accepted |
| [0089](0089-persistent-vector-index.md) | SQLite 持久向量索引（BLOB + 暴力余弦，sqlite-vec 等价本地方案） | Accepted |
| [0091](0091-shell-network-ssrf-guard.md) | 把 shell 网络出口纳入 SSRF 守卫（`builtin:ssrf-shell`） | Accepted |
| [0092](0092-sensitive-file-guard.md) | 内置敏感文件守卫（`builtin:sensitive-file`，默认需审批） | Accepted |
| [0093](0093-adaptive-orchestration-verifier-retry.md) | 自适应编排路由（OrchestrationPolicy / AutoPilot v2）与验证器驱动重试 | Accepted |
| [0094](0094-best-of-n-executor.md) | Best-of-N 执行器（隔离候选 worktree / 验证器选优 / 预算上限，接入 MissionDriver 与 AutoPilotRunner） | Accepted |
| [0095](0095-orchestration-ab-pilot.md) | 同预算编排 A/B 基准（single-pass vs verifier-retry vs best-of-N；真实 provider pilot，3 任务均 p=1） | Accepted |
| [0096](0096-sensitive-file-guard-hardening.md) | 敏感文件守卫加固（.envrc/.yarnrc.yml、云 CLI/sso 缓存、浏览器凭据库、keychain） | Accepted |
| [0097](0097-repo-bestofn-verifier-retry-ab.md) | 真实仓库级 p<1 任务 repo-bestofn 同预算 A/B（single-pass 0/2、verifier-retry 2/2、best-of-N 0/2） | Accepted |
| [0098](0098-repo-guard-verifier-retry-replication.md) | 第二个真实仓库级 p<1 任务 repo-guard：复现 verifier-retry 2/2 vs single-pass 0/2 vs best-of-N 0/2 | Accepted |
