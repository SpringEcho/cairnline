# Cairnline

> **模型自述（外部不信任）**：本页的状态、验收与“已完成/PASS”结论是我（模型）的第一人称自述，不是独立外部审计结论。外部读者不应直接信任这些自述；请以 git 提交、CI 运行日志、可复现命令及原始报告为准。

**面向 DeepSeek Harness（DSH）的持久任务运行时——并延伸到其它 agent 后端。**

> **我的当前自述：M4 进行中 — `0.4.0-alpha.0`**。我自述 M3 已在 `0.3.0-beta` 条件收口（M2 已在 `0.2.0-alpha.0` 按声明范围收口）。我自述已交付：持久 MissionRuntime 工作流、并行 DAG driver、每 attempt 独立 git worktree + MergeQueue/锁、CLI 与 QEMU microVM 容器 worker、默认容器隔离配置 + 离线 QEMU runtime 安装器/clean-room 检查、冲突 mission 驱动 + HITL dashboard/通知、本地 llama.cpp 模型与 dataDir 实例锁。M4 我目前自述已实现：MemoryService seam + 随包 multilingual-e5-small MIT INT8 ONNX 本地神经嵌入（384维）、SQLite FTS5 混合索引、凭据拒绝/无内容审计/主题冲突/global 审核门；失败→提案流水线 + MissionDriver 自动捕获（永不自动生效）；评测回归门禁 + CLI/CI 基线自检；TieredModelRouter（strong/standard/cheap）预算感知降级；memcore 只读导出/反向查询桥；真实外部 provider smoke（DeepSeek chat + 阿里云百炼 `text-embedding-v3`）；`cairnline_memory`/`cairnline_proposals` 工具。以上均为模型自述，不是独立证明。我不声称 M4 已达 `1.0.0`：完整目标指标基线、审核 UI/accepted 提案 PR 自动化、完整政策/兼容/安全文档与外部贡献者仍待收口，见 [docs/m4-gates.md](docs/m4-gates.md) 与 [docs/m3-acceptance.md](docs/m3-acceptance.md)。

[English README](README.md) · [设计文档](docs/DESIGN.md) · [ADR 决策记录](docs/adr/README.md) · [路线图](ROADMAP.md)

---

## 为什么

DSH 是一套干净、可扩展的 agent 内核：Cordis 插件树、事件溯源会话日志、带把关的工具流水线，以及 sandbox / approval / llm / fs 等可替换 seam。但它目前仍是 **turn 级 harness**：

- 目标、工作流、后台任务、工作区 diff 都活不过进程；
- 完成靠模型自述，没有独立评估器，也没有预算账本；
- 上下文靠有损摘要和启发式 token 估算；
- 并行工人共享文件系统，写入范围只是提示，没有合并队列；
- 安全边界只到文件写入，网络、进程、凭据不设防；
- 没有轨迹级评估闭环，失败不会沉淀为更好的技能或策略。

Cairnline 是一个 **Harness+ 叠加层**：以 DSH bundle / 插件形态补上缺失的"任务层"，不 fork、不修改 DSH 内核。

> Cairnline 是独立社区项目，与 DeepSeek 无隶属关系，也不获其背书。DSH 为 MIT 许可；见 [LICENSE](LICENSE) 与致谢。

## 要做的事

1. **Mission Runtime** —— 持久、可恢复、带预算的长任务；完成由独立评估器凭证据认证，而不是模型自称完成。
2. **Durable Orchestration** —— 带检查点的工作流、带租约与围栏令牌的任务板、按工人隔离的工作区、串行合并队列。
3. **Context & Memory** —— 精确的按路由 token 计量、按预算组装的上下文编译器、工具/技能渐进披露、结构化 compaction 检查点、带混合召回的分层记忆。
4. **Policy & Security** —— 声明式策略引擎、限定作用域且可撤销的授权、凭据代理、SSRF 与出口守卫、委派能力衰减、随安装包交付的容器级隔离。
5. **Eval & Learning** —— 可复现的任务夹具与指标、与 vanilla DSH 的 A/B 对比、失败 → eval 用例 → 技能/策略提案的人工审核闭环。

### 设计原则

- **持久优先**：先写状态再做副作用；已经确认的事件不会因崩溃丢失。
- **先度量，再强大**：没有指标的能力不进主线。
- **规则进策略，不进提示词**。
- **完成靠证据，不靠自述**。
- **替换提供方，不 fork 内核**。
- **上下文经济学**：按需检索、按需加载；常驻上下文是预算。

## 架构轮廓

```
L2 体验层      Web 面板（任务、预算、证据、授权、记忆）· CLI
L1 Cairnline   Mission Runtime · Orchestrator · Context & Memory
  （DSH 插件）  Policy & Security · Eval & Observability · Store
L0 DSH 内核    Cordis · Session log · AgentLoop · Tools pipeline（不修改）
```

规划包（npm scope `@cairnline/*`，首次发布时注册）：`core`、`store`、`budget`、`context`、`policy`、`eval`、`mission`、`orchestrator`、`workers`、`memory`、`ui`、`bundle`。

## 已定的关键决策

| 主题 | 决定 | 记录 |
|---|---|---|
| 名称 | Cairnline（cairn 路标石堆 + line 路线） | [ADR-0001](docs/adr/0001-adopt-design-and-name.md) |
| 本地存储 | JSONL 事件日志为真源 + SQLite 派生投影 | [ADR-0002](docs/adr/0002-local-storage.md) |
| 向量检索 | 默认内置离线小型多语言嵌入模型 + 外部 API 适配器 | [ADR-0003](docs/adr/0003-embeddings.md) |
| 隔离 | **M3 容器后端必选**；强隔离资产随安装目录交付 | [ADR-0004](docs/adr/0004-container-isolation.md) |
| 评估与预算 | 评估模型默认分离（可手动统一）；mission 总额内分执行/评估子账户 | [ADR-0005](docs/adr/0005-evaluator-and-budget.md) |
| 工人后端 | 通过 `WorkerAdapter` 一等支持非 DSH agent | [ADR-0006](docs/adr/0006-heterogeneous-workers.md) |
| 工作流引擎 | 自研最小持久状态机 | [ADR-0007](docs/adr/0007-workflow-engine.md) |
| 能力清单 | 显式声明能力，委派严格衰减 | [ADR-0008](docs/adr/0008-capability-manifest.md) |

## 试用 M1 alpha

要求：DSH 0.3.x（已在 `0.3.0-rc.2` 上验证）、Node `>=24.22.3`。bundle 除 Node 内建模块外**零运行时依赖**，是单一包（`@cairnline/bundle`）。

```powershell
git clone https://github.com/SpringEcho/cairnline.git
dsh plugin --profile web add .\cairnline
```

想先在隔离环境评估？用 `dsh --profile smoke --from-default-profile headless` 建一个 profile 再安装；在仓库里跑 `node scripts/eval.mjs` 与 `node --test`。默认配置在 [`src/config.js`](src/config.js)，可在 profile patch 的 `cairnline` 行下覆盖（见 [`docs/DETAIL.md`](docs/DETAIL.md) 与 [`cordis.patch.yml`](cordis.patch.yml)）。

M1 / M1.1 实际交付（有测试与离线夹具验证；不等于 G1–G8 已验收）：

- **预算账本**——JSONL 事件日志 + SQLite 投影；每次 LLM 流在派发前预留、按提供方用量结算。**默认 `budget.mode: advisory`：账本照常记录并显示限额/压力，但不拦截模型流。** 需要硬上限时显式设 `budget.mode: enforce`；此时对话账户 `session:<id>` 是总信封，辅助调用（`auto-review`、`session-title` 等）记入子账户 `session:<id>:aux`（默认子限额为主限额的 20%）并上卷到总额。默认内置 DeepSeek 官方 CNY 峰谷价目表（缓存命中/未命中输入与输出分开计价；`budget.pricing.holidays` 可配法定节假日），`costMicros` 默认 micro-CNY；未知路由仍记 0。`wallMs` 仅展示（从账户创建起算），永不作为预留硬桶。`MissionBudgetCoordinator` 持久化会话→mission 绑定；`cairnline_mission`（create/bind/limits/status）或 `options.missionId` 把 `session:<id>` 挂到 `mission:<id>:total` 下（已存在会话用审计事件 `account.reparented` 迁移），执行/评估/aux 统一上卷到 mission 信封。默认 `tokensIn 100M / tokensOut 2M`（应急值）。工具：`cairnline_budget`、`cairnline_mission`。
- **CJK 感知的 token 计量**——内建的是*估算器*（CJK 约 1 token/字，其余约 4 字符/token），支持可插拔 tokenizer 适配器与用量校准。**默认不带精确 tokenizer**。M2 的自适应校准（ADR-0012）按 `purpose|route` 从提供方 usage 学习比值并在预留前应用滚动中位数：live usage 严格在线回放中 conversation 平均绝对误差 5.06% → **0.77%**、auto-review 11.91% → **1.92%**（均值 ≤3% 达标）；但最大单次离群误差（9.33% / 3.53%）与精确 tokenizer 仍待 G2 评审。
- **工具与技能渐进披露**——核心工具保留可见；其余已观测工具用 fail-open deny-list 隐藏（host ∪ agent 作用域目录并集，`tools/change` 刷新）——这是 live 热加载时 allow-list 用残缺目录把 115 个工具砍到 4 个之后的事故修复。隐藏工具用 `cairnline_tool_search` 搜索、`cairnline_tool_activate` 激活。隔离 headless profile 中常驻工具 27→22、估算 schema token 5583→4360，属窄验证不是总体基准。技能目录消息在 prepend `agent/pre-step` 监听器中压缩（`src/context/skill-catalog.js`：名称 + 96 字短描述；`source.entries` 与按需 `skill` 加载不变）；种子技能集隔离 DSH 实测目录 1150→396 估算 token（−65.6%），按需加载正文已验证。
- **策略引擎 + 审批记忆**——对工具名与参数的 `allow` / `ask` / `deny` 规则；`allowed-once` 批准会变成持久 grant（会话 + 精确参数摘要 + TTL + 次数）；可撤销；`deny` 不能被授权绕过。
- **SSRF 守卫**——拦截私网、回环、链路本地、元数据与保留地址（IPv4、IPv6、数字形式、过渡形式、本地/内网主机名、非 HTTP(S) 协议），可选 DNS 解析并检查每个地址。

alpha 的已知限制见 [`docs/DETAIL.md`](docs/DETAIL.md)：M1 已按 ADR-0010 收口为 **M1.1 usable（部分范围）**；G1 技能目录压缩已按 A 口径通过（自动 top-k 放未来）；G2 均值误差目标经自适应校准达标（精确 tokenizer 放未来）；G3 真实基线、官方价格成本、崩溃一致性恢复 3/3 与安全拒绝 4/4 已记录；G4 官方价目表与 mission 父账户已实现；Mission Runtime 已实现状态机、EffectLedger、MissionDriver、ArtifactStore + Handoff、DSH subagent 适配器（假 activation）、workspaceCommit 校验、显式 GC、自动工具→effect、插件 workflow 接线、opt-in 85/15 角色子账户、预算拒绝自动阻塞、MissionSupervisor tick 与 opt-in `cairnline_workflow` action ACL（配置级信任，非真实用户认证）。真实 DSH 宿主 + 实 provider 端到端、ACP/CLI/容器 adapter、评估器只读能力约束、自动提额/重试策略、引用钉住/自动 GC、合并队列/HITL 仍属后续；预算默认 advisory，`wallMs` 不作为硬上限；重定向跳未逐跳复检。

## 路线图

| 里程碑 | 重点 | 状态 |
|---|---|---|
| **M0** | 设计冻结、命名、治理、公开仓库 | ✅ 完成（本提交） |
| **M1** `0.1.0-alpha` / `0.1.1-alpha.0` | 预算账本、CJK 感知估算、fail-open 工具渐进披露、审批记忆、SSRF 守卫、确定性夹具；M1.1 增加 aux 子在会话总额下上卷 + 事故修复 | ✅ 已收口为 M1.1 usable（部分范围，ADR-0010）；skill 接线、精确 tokenizer、真实 A/B 与成本账转入 M2 门禁 |
| **M2** `0.2.0-alpha.0` | Mission Runtime、评估器、崩溃恢复、结构化 compaction、真实 DSH headless 强杀恢复 smoke | ✅ 按声明范围收口，见 [docs/m2-acceptance.md](docs/m2-acceptance.md) |
| **M3** `0.3.0-beta` | 持久工作流、租约/围栏、worktree + **必选 QEMU microVM 容器隔离**、合并队列、冲突/HITL、本地 llama.cpp 模型、dataDir 实例锁 | ✅ 条件收口；外部暂缓验证见 [docs/m3-acceptance.md](docs/m3-acceptance.md) |
| **M4** `1.0.0` | 记忆服务 + 随包 e5-small 神经嵌入 + SQLite FTS5、失败→提案、回归门禁、模型分层路由/降级、memcore 桥、真实 provider smoke | 🚧 进行中（`0.4.0-alpha.0`）；剩余缺口见 [docs/m4-gates.md](docs/m4-gates.md) |

完整架构、数据模型、流程、威胁模型与退出标准见 [docs/DESIGN.md](docs/DESIGN.md)。

## 参与贡献

代码库已随 M1 开放，欢迎贡献。请先读 [CONTRIBUTING.md](CONTRIBUTING.md)、[GOVERNANCE.md](GOVERNANCE.md)、[CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)。提交需 DCO 签署（`git commit -s`）。安全问题只走 [SECURITY.md](SECURITY.md) 的私下渠道，不要开公开 issue。

## 许可与致谢

Cairnline 以 [MIT License](LICENSE) 发布。

它构建于 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（`@deepseek-ai/dsh`，同为 MIT，Copyright (c) 2026 DeepSeek）。Cairnline 与 DeepSeek 无隶属关系，也不获其背书。
