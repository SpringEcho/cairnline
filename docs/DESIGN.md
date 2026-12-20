# Cairnline 设计文档

> **面向 DeepSeek Harness 的持久任务运行时（Durable Mission Runtime）**
> 项目名：**Cairnline**（M0 查重后定名，见 4.2）

| 项 | 内容 |
|---|---|
| 文档状态 | **Frozen v1.0 — M0 通过（设计冻结）** |
| 日期 | 2026-12-19 |
| 许可 | MIT（项目代码与文档） |
| 基线 | `@deepseek-ai/dsh` 0.3.0-rc.2（MIT，Copyright (c) 2026 DeepSeek） |
| 关系 | 非官方社区项目；不 fork DSH 内核，以 DSH bundle / 插件形态叠加 |
| 仓库 | `https://github.com/SpringEcho/cairnline`（公开，MIT） |
| npm scope | `@cairnline/*`（registry 查无占用；发布时注册，回退名见 4.2） |
| 当前阶段 | **M0 完成**：设计冻结、命名定案、公开仓库与治理文档建立；下一步 M1 |

---

## 1. 摘要

DSH 已经提供了一套干净、可替换的 agent 内核：Cordis 插件树、事件溯源会话日志、带把关的工具执行流水线，以及 sandbox / approval / llm / fs / subagent 等能力 seam。但它目前是 **turn 级 harness**：目标、工作流、后台任务、文件快照都活不过一个进程，完成判定依赖模型自述，上下文是被动摘要，多智能体没有隔离与合并，权限只覆盖文件写入。

**Cairnline 是一个专为"强"而生的叠加层（Harness+）**，不改 DSH 内核，通过官方扩展点补上五件事：

1. **Mission Runtime** — 持久、可恢复、带预算、由独立评估器认证完成的长任务。
2. **Durable Orchestration** — 可检查点恢复的工作流，带租约与围栏令牌的任务板，按工人隔离的工作区与合并队列。
3. **Context & Memory** — 精确 token 计量、按预算动态组装的上下文、渐进披露的工具/技能、结构化 checkpoint、可检索的分层记忆。
4. **Policy & Security** — 声明式策略引擎、可记忆/可撤销的授权、凭据代理、网络出口与 SSRF 防护、能力衰减的委派。
5. **Eval & Learning** — 以评测集和轨迹为度量，建立"失败 → 案例 → 技能/策略提案 → 人工审核"的可累积循环。

设计哲学：**先可度量，再强大；先持久，再自治；规则进策略，不进提示词；完成靠证据，不靠自述；替换提供方，不 fork 内核。**

---

## 2. 背景与问题

### 2.1 现状基线（DSH 0.3.0-rc.2）

- 安装位置：npm 全局安装（本机为 `C:\Users\Fancy\AppData\Roaming\npm\node_modules\@deepseek-ai\dsh`），约 300 个 `@deepseek-ai/*` 运行时包。
- 本机 `web` profile 叠放 11 个 bundle、7 个社区插件、4 个 MCP server（godot / minecraft_dev / kinocut / memcore）。
- 本会话观测：系统提示常驻约 **115 个工具定义**（37 内核 + 10 插件 + 68 MCP），另有 **21 条 skill 摘要**常驻。大量 schema 与本任务无关，这是实打实的上下文税。
- 官方包 README 的"已知限制"中，与自治相关的条目大量标注"暂缓 / 未决定 / 未承诺"。本设计把它们视为需求输入，而非缺陷指控。

### 2.2 要解决的问题（按优先级）

| 编号 | 问题 | 证据要点 |
|---|---|---|
| P1 | 目前是 turn 级 agent，不是 mission 级 | Goal 限定同会话，resume/fork 后需人工再授权，无独立评估器，仅有 round 上限；Ralph/Workflow 仅前台、无检查点、无预算；Jobs 进程本地；工作区 diff 只活在 Host 进程内 |
| P2 | 多智能体"能跑不可管" | Agent Team 单进程、write scope 仅是提示、无 worktree/合并/锁、owner 不自动释放；Fork 是静态快照；Workflow 失败不重试 |
| P3 | 上下文有损且昂贵 | 压缩只留摘要文本且缩不了系统提示/工具/前缀；TokenMeter 为 4 字符/token 启发式，官方自认低估 CJK 与 JSON Schema；skill 全量目录、正文无上限不版本化；工具 guidance 残留 |
| P4 | 无长期记忆 | 原生仅有会话日志与实验性 session search（同步 SQLite、token 召回、无 continuation、无授权）；长期记忆靠外挂 memcore |
| P5 | 安全边界只在文件写 | Sandbox 不表达网络/进程/凭据；Windows ACL `partial`；`web_fetch` 不审批且可打内网与元数据；审批仅一次性、不带参数；Hooks 不能改写输入、不能运行级硬停 |
| P6 | 模型经济与评估缺位 | 无自动路由/降级/成本账本；重试策略粗糙（always 模式重试永久错误）；无内置轨迹评分与回归门禁，无失败→eval→skill 闭环 |

---

## 3. 目标与非目标

### 3.1 目标（可验收）

| 编号 | 目标 | 验收口径（M4 时） |
|---|---|---|
| G1 | **持久**：任务状态、预算、证据、检查点不随进程丢失 | 在任意步骤强杀 Host，重启后 mission 可自动恢复到可继续状态；已确认事件零丢失 |
| G2 | **可度量**：每个任务有 token/费用/时长/人工干预账本 | 任意 mission 可导出一份完整成本与干预报告 |
| G3 | **证据驱动完成** | 默认配置下，mission 进入 `completed` 必须伴随通过验收标准的证据包；"模型自称完成但评估不通过"计入失败指标 |
| G4 | **可治理的安全** | 高风险动作可被声明式策略拦截或要求审批；授权可记忆、限定作用域、可撤销并留审计；委派能力严格⊆父级 |
| G5 | **上下文经济** | 与本任务无关的工具/技能定义不再常驻完整正文；受支持路由的 token 估算误差 ≤ 3%；同等任务上下文 token 显著低于基线 |
| G6 | **可并行的生产级编排** | 支持按工人隔离的工作区、带租约与围栏令牌的任务板、串行合并队列；过期工人无法污染结果 |
| G7 | **可累积** | 内置评测集可在 vanilla DSH 与 Cairnline 间 A/B 对照；失败可沉淀为 eval 用例、skill 或策略提案 |
| G8 | **可分发** | MIT 开源、npm 安装、文档齐全、CI 全绿、上游兼容矩阵公开 |

### 3.2 非目标（明确不做）

- 不 fork、不原地 patch DSH 内核或安装产物（与既有 purge 式补丁相反，全部走插件/组合层）。
- 不训练或托管模型；不提供模型网关。
- 不做通用容器编排平台（K8s 式调度）；只做工人级隔离与可选容器后端。
- 不自动修改自身策略或技能：学习闭环的最终合入必须经过人工评审。
- 不替代 memcore / LLM-Wiki / 既有会话日志；它们是可接入的适配器。
- 不承诺对外部副作用"恰好一次"；只承诺意图可追溯与补偿可定义。
- 不追求 GUI 优先；Headless 核心先行的 CLI/组合能力是第一等公民。

---

## 4. 定位、命名与设计原则

### 4.1 定位

- **一句话**：Cairnline 给 DSH 装上"任务层"——让 agent 从"回答一轮"升级为"接手一件有预算、有验收、可中断续跑的事"。
- **与 DSH 的关系**：下游 bundle。DSH 负责单会话循环、工具执行、沙箱与审批原语；Cairnline 负责任务、预算、证据、恢复、编排与评估。
- **与现有社区插件的关系**：memcore 作为可选语义记忆适配器；pilot / mobile 等 UI 与访问插件互不冲突；policy 层不与 prompt 补丁类插件叠加到同一职责。

### 4.2 命名（M0 定案）

- 定名 **Cairnline**：**cairn**（山路上堆石为记的路标，代表旅途中每一个可核验的停留点）+ **line**（路线）。寓意"把长任务铺成一条由可恢复、可验证的路标串成的路"。
- 查重结果（2026-12-19，npm registry 与 GitHub 公开搜索；属工程查重，非法律意见）：
  - 原工作名 Marathon 的 **`dsh-marathon` 已被其他维护者占用**（npm 0.0.2，"Marathon runs for dsh agents"），弃用；其后考察的 Longhaul（有 `pi-longhaul` 与同类长会话项目）、Relayline（有同类 hand-off 项目）、Waystation（`dsh-waystation` 已存在）、Longwatch、Longkeep 等也因同名或领域近似而弃用。
  - `cairnline`、`dsh-cairnline`、`cairnline-harness` 在 npm registry **均无记录**，`@cairnline` scope 下无包。
  - GitHub 上 `cairnline` 同名仓库仅 6 个以内的个人小仓库（最高 1 star，无同名 agent harness 项目）；`SpringEcho/cairnline` 当时不存在。
- 仓库路径：`https://github.com/SpringEcho/cairnline`；npm scope：`@cairnline/*`，发布时注册。若 scope 被抢注，回退到 `dsh-cairnline` / `cairnline-harness` 单包名（当前均空闲）。
- 商标正式检索留待 M1 前做一次基础查询；见 ADR-0001。

### 4.3 设计原则

1. **Durable by default**：任何"已经答应用户"的状态变更，必须先落盘再执行副作用。
2. **Measured before powerful**：没有指标的能力不进主线。
3. **Policy over prompts**：能用规则表达和执行的约束，不写进自然语言提示。
4. **Evidence-based completion**：完成是可验证的事实，不是模型的陈述。
5. **Replace providers, don't fork**：只通过 seam 替换实现；不修改安装产物。
6. **Context economy**：默认少即是多；按需检索、按需加载、按需记忆。
7. **Upstream-friendly**：优先贡献上游可接受的通用修复；私有能力保持在下游包。
8. **Least privilege & attenuation**：工人、评估器、记忆写入各自只拿到所需能力，委派只减不增。

---

## 5. 用户与典型场景

| 角色 | 诉求 |
|---|---|
| 独立开发者 / 重度用户 | 睡前交办一个有预算的长任务，早上看到完成证据或清晰的阻塞原因 |
| 团队负责人 | 审计每个任务的成本、人工干预、授权与证据；定义组织级策略 |
| 插件开发者 | 在稳定的任务/工具/策略扩展点上二次开发 |
| 开源贡献者 | 清晰的模块边界、可本地运行的评测与贡献指南 |

**典型场景**

- S1 **长程迁移**：仓库级重构，跨数十文件、多轮测试；中途崩溃可续跑，超预算停机。
- S2 **并行修复**：一个 mission 拆出 N 个任务，每个工人在独立 worktree 修复并附证据，合并队列串行集成。
- S3 **深度调研**：多源检索 + 交叉验证；证据包含来源、摘录、判分理由。
- S4 **定时巡检**：schedule 触发只读巡检 mission；输出结构化报告与异常证据，不写业务数据。
- S5 **受控自动化**：需要发外部请求/改远端状态的任务，经策略审批与效应账本（Effect Ledger）执行。

---

## 6. 术语表

| 术语 | 含义 |
|---|---|
| Mission | 用户交办的持久工作单元：目标、验收标准、预算、策略、状态、产物 |
| Plan | Mission 的任务 DAG（可由用户给定或模型提议、经接受后生效） |
| Task | Plan 的一个节点：一个目标、依赖、交付物、预算份额、最大尝试次数 |
| Attempt | Task 的一次执行尝试；失败重试产生新 Attempt，旧 Attempt 永不改写 |
| Run | 一次 Host 进程内的运行时执行实例；恢复后是新 Run |
| Worker | 执行 Attempt 的智能体实例（进程内 subagent / 子进程 / 容器），持有工作区与租约 |
| Lease | 任务的所有权租约，带 TTL、心跳与单调递增的围栏令牌（fencing epoch） |
| Checkpoint | 可恢复点：会话 seq、工作区 commit、产物引用、预算快照、计划快照 |
| Evidence | 可核验证据：命令输出、测试报告、文件哈希、截图、评审理由 |
| Evaluator | 独立评估器：确定性检查、LLM judge 或人工签署 |
| Budget | 预算桶：token 入/出、货币、墙钟、工具调用数、round 数 |
| Policy / Grant | 声明式规则与有限期授权（作用域、次数、参数摘要） |
| Effect | 有外部副作用的动作（写远端、发消息、支付）及其账本记录 |
| Handoff | 一个 Attempt 结束时写给下一个尝试的结构化交接简报 |

---

## 7. 总体架构

### 7.1 分层

```
┌─────────────────────────────────────────────────────────────────────┐
│ L2 体验层      Web 面板（Mission 看板 / 预算 / 证据 / 授权 / 记忆） · CLI │
├─────────────────────────────────────────────────────────────────────┤
│ L1 Cairnline（Harness+ 叠加层，全部为 DSH 插件 / bundle）                 │
│  ┌──────────────┐ ┌──────────────┐ ┌───────────────┐ ┌────────────┐ │
│  │ Mission      │ │ Orchestrator │ │ Context &     │ │ Policy &   │ │
│  │ Runtime      │ │ (Durable WF, │ │ Memory        │ │ Security   │ │
│  │ + Budget +   │ │  Task Board, │ │ (Token,       │ │ (Rules,    │ │
│  │ Evaluator    │ │  Workers,    │ │  Compiler,    │ │  Grants,   │ │
│  │ + Recovery   │ │  Merge Queue)│ │  Checkpoint,  │ │  Broker,   │ │
│  │              │ │              │ │  Memory)      │ │  Guards)   │ │
│  └──────────────┘ └──────────────┘ └───────────────┘ └────────────┘ │
│  ┌──────────────────────────┐ ┌───────────────────────────────────┐ │
│  │ Eval / Observability     │ │ Store（事件日志 + 投影 + 工件）    │ │
│  └──────────────────────────┘ └───────────────────────────────────┘ │
├─────────────────────────────────────────────────────────────────────┤
│ L0 DSH 内核（不修改）                                                  │
│  Cordis · Session log · AgentLoop · Tools pipeline · SystemPrompt     │
│  ctx.llm ctx.tools ctx.fs ctx.shell ctx.sandbox ctx.approval          │
│  ctx.goals ctx.subagents ctx.jobs ctx.schedule ctx.compaction         │
│  ctx.tokenMeter ctx.sessionQuery ctx.web …                           │
└─────────────────────────────────────────────────────────────────────┘
```

### 7.2 运行时拓扑

- **单机优先**：一个 Host 进程内加载 Cairnline bundle；状态存于 `$DSH_HOME/cairnline/`（事件日志为真源，SQLite 为派生投影，工件内容寻址存放）。
- **协调者模式**：Mission 的协调会话（lead）负责规划与调度；工人是 DSH subagent（或外部执行），各自拥有会话与工作区。
- **单写者**：每个 mission 同一时刻只有一个 leader（文件锁 / 租约），事件追加与状态迁移都在领导者内串行化。其他进程、其他客户端只读投影。
- **可选容器后端**：隔离要求高的任务把工人放进容器（后续里程碑）；默认桌面场景用 git worktree / 目录快照。
- **无服务器依赖**：默认零外部服务；团队共享、遥测导出等均为可选适配器。

### 7.3 包规划

所有包名规划在 `@cairnline/*` scope 下（发布时注册）。每包都是 DSH 插件或纯库，通过 `cordis.patch.yml` 的 `insert` 组合；随附一个 `bundle` 包完成装配。

| 包 | 职责 | 使用的 DSH 扩展点 | 里程碑 |
|---|---|---|---|
| `core` | 领域类型、事件 schema、状态机、不变量校验、错误码 | 纯库 | M1 |
| `store` | Mission 事件日志（JSONL）、SQLite 投影、迁移、租约与锁、工件仓库 | 无（Host 侧服务） | M1 |
| `budget` | 预留/结算账本、价目表、熔断与降级策略 | `agent/pre-step`、LLM 适配器包装、`tools/execute` 环绕 | M1 |
| `context` | 精确计量 provider、上下文编译器、工具/技能渐进披露、结构化 compaction 后端 | `ctx.tokenMeter`、`ctx.systemPrompt`、`ctx.tools`、`ctx.compaction`、`ctx.skill` 提供方 | M1→M2 |
| `policy` | 规则引擎、授权与撤销、审批增强、凭据代理、SSRF 防护、委派衰减 | `tools/pre-execute`、monotonic guards、`ctx.approval`、`ctx.web`、`ctx.userQuestions` | M1 |
| `eval` | 任务夹具、判分、指标、回放、A/B 报告 | `dsh-testkit`、`dsh-llm-replay`、`ctx.sessionQuery` | M1（最小）→M4 |
| `mission` | Mission 服务、Plan、评估器编排、恢复、续跑驱动 | `ctx.goals` 扩展、`agent/*` 事件、`ctx.tools`、`ctx.schedule` | M2 |
| `orchestrator` | 持久工作流引擎、任务板、租约、重试、Handoff | `ctx.subagents` provider、`ctx.jobs` 持久化 provider、`ctx.schedule` | M2→M3 |
| `workers` | worktree/容器工作区提供方、合并队列、冲突任务 | experimental worktree、`ctx.sandbox`、`ctx.subprocess` | M3 |
| `memory` | 记忆服务、本地适配器、memcore 桥 | `ctx.tools`、compaction、`ctx.sessionQuery` | M3 |
| `ui` | 客户端面板（看板、预算、证据、授权、记忆、评测） | DSH Web client slots | M2 起逐步 |
| `bundle` | 组合 patch、默认策略与配置、兼容性探测 | `dsh` bundle 清单 | M1 |

> 说明：M1 不要求所有包同时存在；`core/store/budget/context/policy/eval/bundle` 是"快赢"子集，可独立发布 alpha。

---

## 8. 核心数据模型与不变量

### 8.1 实体

| 实体 | 关键字段（概念） |
|---|---|
| Mission | id、revision、objective、acceptance[]、budget、policyRef、phase、planRef、createdAt、deadline?、labels |
| AcceptanceCriterion | id、kind（deterministic / judge / human）、spec、required |
| Plan | id、version、tasks[]、edges[]、source（user / model-proposed）、acceptedBy |
| Task | id、missionId、deps[]、goal、deliverableSchema?、budgetShare、maxAttempts、status、ownerAttempt? |
| Attempt | id、taskId、workerId、sessionId、status、startedAt、endedAt、exitReason、usage、checkpointRef?、handoff? |
| Worker | id、kind（in-process / subprocess / container）、modelRoute、workspaceRef、capabilities[] |
| Lease | taskId、workerId、epoch（围栏令牌）、expiresAt、lastHeartbeatAt |
| Checkpoint | id、missionId、taskId?、sessionId+seq、workspaceCommit、artifactRefs[]、budgetSnapshot、planVersion、createdAt |
| EvidenceItem | id、kind、contentRef、sha256、producedBy、createdAt、criterionId? |
| Evaluation | id、missionId、criterionId、verdict（pass/fail/uncertain）、evidenceIds[]、evaluator、rationale、createdAt |
| BudgetAccount | scope（mission/task/attempt）、limits{}、reserved、settled、currency、updatedAt |
| EffectRecord | id、missionId、attemptId、tool、argsDigest、idempotencyKey、status（intent/committed/failed/unknown）、externalRef?、compensator? |
| PolicyRule | id、matcher{tool?, args?}、decision（allow/ask/deny）、obligations[]、priority、source |
| Grant | id、subject、ruleRef、scope、usesLeft?、expiresAt?、issuedBy、reason、revokedAt? |
| MemoryRecord | id、scope、kind、content、refs[]、source、confidence、importance、createdAt、lastUsedAt、expiresAt? |
| EvalCase / EvalRun | 夹具定义 / 运行配置、结果、指标、与基线的差异 |

### 8.2 状态机

**Mission**

```
draft ──arm──▶ ready ──start──▶ running ──all tasks done──▶ verifying ──pass──▶ completed
                  ▲                 │  ▲                        │
                  │                 ▼  │                        └─fail（可返工）─▶ running
                  │              paused ◀── human ──▶ (resume)
                  │                 │
                  │                 ├─▶ blocked（reason code：needs-human / budget-exhausted / evaluator-budget-exhausted /
                  │                 │              policy-denied / dependency-failed / evaluator-unavailable / isolation-unavailable）
                  │                 │
                  └─────────────────┴─▶ cancelled（终态）/ failed（终态，重试耗尽）
```

- `completed` 只能由评估聚合（全部 required criteria 为 pass，或有人工签署的 override 记录）触发。
- `blocked(reason)` 保留完整上下文，可供人或策略恢复；恢复是新 revision。
- 每次迁移携带 `expectedRevision` 做 CAS；重复/过期迁移被拒绝并记录。

**Task**：`pending → ready → claimed(running) → submitted → verifying → done | failed | superseded`；`blocked`、`cancelled` 为旁路。失败重试产生新 Attempt，旧 Attempt 只读。

**Attempt**：`starting → active → (submitted | failed | cancelled | orphaned) → settled`。`orphaned` 是恢复器对失联租约的判定。

### 8.3 不变量

1. **单写者**：一个 mission 同时只有一个 leader；所有事件由 leader 在锁内追加。
2. **先写后做**：任何会改变外部世界的动作，先记 `effect.intent`；任何被承诺的状态先持久化再回复调用方。
3. **预算守恒**：对任意账户，`settled + reserved ≤ limit`（硬上限）；预留只能结算或释放一次。
4. **证据充分**：`Evaluation(pass)` 必须引用至少一条存在且哈希匹配的 Evidence；`completed` 必须引用全部 required Evaluation。
5. **围栏**：任务提交必须携带与当前租约一致的 `epoch`；被抢占后的旧工人提交一律拒绝。
6. **能力衰减**：子 worker 的授权集合 ⊆ 父级；评估器默认只读。
7. **引用有效**：Checkpoint 引用的会话 seq、工作区 commit、工件哈希在恢复时必须可解析，否则标记 `corrupt` 并阻塞而非猜测。
8. **事件不可变**：事件只追加；更正通过新事件表达；投影随时可从事件日志重建。

---

## 9. 组件设计

### 9.1 Mission Runtime

**职责**：定义与编辑 mission、编译 Plan、调度 Round、协调评估、恢复。

- **Mission 服务**：创建/编辑/武装/暂停/恢复/取消；状态机与 CAS；对外事件（与 DSH `goal/changed` 类似的进程内通知 + 持久事件）。
- **规划**：用户可直接给 Plan；或由协调者在只读探索后产出 `plan.proposed`，经接受（策略可要求人工确认）后写入 `plan.accepted`。Plan 版本化，任务中途变更以新版本追加，已开始的 Attempt 记录其依据版本。
- **续跑驱动**：仅当 mission 为 `running`、未阻塞、预算未耗尽、无待人类输入时推进；何时等后代结束由编排器报告。与 DSH goal driver 的差异：状态外置、可跨进程恢复、可被策略与评估器阻断、有预算。
- **恢复入口**：见 10.2。
- **Human-in-the-loop**：需要人工时生成一个明确问题（复用 userQuestions 形态），附带上下文、选项与超时策略；不得默默阻塞。

### 9.2 Budget & Effect Ledger

**预算桶**：`tokensIn`、`tokensOut`、`costMicros`（默认 USD×1e6，可配其他币种）、`wallMs`、`toolCalls`、`rounds`。作用域：mission / task / attempt。

**预留—结算协议**

1. 准入前调用 `reserve(scope, estimate)`；估算取请求最大输出 + 提示 token（优先精确 tokenizer）+ 工具调用预扣。
2. 不足则拒绝准入：返回结构化 `BUDGET_EXHAUSTED`，由运行时把 mission 置 `blocked(reason=budget-exhausted)` 或按策略降级（仅当策略显式允许降级路由）。
3. 完成后 `settle(actualUsage)`；提供方用量优先（区分缓存命中价格）；无用量则结算估算并标记 `approx`。
4. 租约过期/崩溃：超过宽限期的未结算预留释放，未完成调用按"未知"计入并在对账事件中说明。
5. 用户提高上限只通过显式 `budget.limit_changed` 事件，可由策略要求二次确认。

- **价目表**：按 provider+model 配置输入/输出/缓存价格，带生效日期与版本；价格变更不影响历史账。
- **熔断**：默认 80% 软阈值发通知；100% 硬停。超预算绝不静默继续。
- **墙钟**：mission `deadline` 或 wallMs 达标时，取消当前执行并进入 blocked。
- **并发正确性**：并行工人共享 mission 账户时依靠预留防止超卖。
- **评估预算归属（M0 定案，ADR-0005）**：mission 总预算内设两个保护性子账户——**执行（默认 85%）**与**评估（默认 15%，可配）**。工人调用、工具与编译等执行开销记入执行子账户；确定性检查消耗与 judge 模型调用记入评估子账户；两者都上卷到 mission 总额。评估子账户耗尽时 mission 置 `blocked(reason=evaluator-budget-exhausted)`；执行方不得挪用评估子账户，人类可显式调整比例或追加额度（记 `budget.limit_changed`）。这样既不让评估成本挤占干活预算，也保证"验证到最后一步"不会因执行方烧光预算而失效。

**效应账本（Effect Ledger）**

- 工具声明 `sideEffect` 等级（none / idempotent / non-idempotent）与可选 `compensator`。
- 调用前写 `effect.intent`（含幂等键 = attemptId + toolCallId，参数摘要）；成功后写 `effect.committed`。
- 恢复时遇到未决 intent：幂等工具可重试；非幂等工具**不自动重试**，标 `unknown`，进入人工/验证器检查，或执行补偿。
- 语义诚实：对外部系统不承诺 exactly-once；承诺"可追溯、可判定、可补偿"。

### 9.3 Durable Orchestration

**持久工作流引擎**

- 输入：Plan（DAG）。每个节点是一个 Task，节点执行 = 启动 Attempt → 等待结算 → 评估。
- 每次状态变化先写事件，再触发下一步；节点完成落检查点（Attempt 输出 + 证据 + 交接 + 预算）。
- **失败分类**：`transient`（网络、限流、临时工位故障）自动重试；`permanent`（约束冲突、不可满足）直接失败并上抛；`verification-failed` 返工（在 maxAttempts 内新开 Attempt 并携带失败证据）；`unknown` 保守处理。
- **重试**：指数退避 + 抖动，有上限；每次重试是全新 Attempt，上下文由 Handoff 简报 + 检查点重建，不重复消费旧对话全文。
- **Handoff 简报**：机器生成的"已完成 / 未完成 / 关键决策 / 证据引用 / 下一步建议 / 已知陷阱"，由上一 Attempt 的检查点与证据派生，模型可补充，评估器可校验。
- **嵌套**：任务内可用子 DAG（深度上限可配）；保存与复用工作流模板在 1.0 之后。
- **取消传播**：取消 mission → 取消进行中的 Attempt → 释放租约与工作区，保留已提交证据。
- **异构工人（M0 定案，ADR-0006）**：工人不限于 DSH 内 subagent。`WorkerAdapter` 抽象把外部 agent 后端当作黑盒工人接入——ACP、Codex CLI、Claude Code CLI、其他 agent harness（经 ACP / CLI / HTTP）。一次 Attempt 对应外部后端的一次有界执行；适配器声明能力（取消、结构化输出、审批透传、隔离方式、最大轮次），缺省能力处按降级契约回退，跨 Attempt 连续性由 Cairnline 的 Handoff + 工作区检查点保证，而不依赖外部后端的会话内部结构。外部工人同样受租约与围栏、预算（优先采用其后端上报用量，否则估算并标 `approx`）、效应账本与评估器约束。DSH 进程内 subagent 是功能最完整的参考实现，而非唯一后端。

**任务板与租约**

- 任务状态与 owner 存于 store；认领是 CAS。
- 租约：默认 TTL 120s、心跳 30s（可配）；心跳失败超阈 → 恢复器回收；每次回收 `epoch+1`。
- 围栏：工人提交结果、写任务状态、进入合并队列时都要带 epoch；store 拒绝旧 epoch。
- 展示：`list_agents` 式快照在 Cairnline 里升级为带状态、所属任务、令牌的稳定分页接口。

**合并队列**

- 串行集成：工人完成后在隔离工作区分支提交 → 合并队列 rebase/merge 到集成分支（或 Mission 分支）→ 触发确定性检查（构建/测试）→ 通过才移动引用。
- 冲突由受限预算的"冲突解决"任务处理；无法自动解决则升级为人工问题，附冲突清单。
- 合并结果与证据关联；被拒绝的提交保留证据与解释。

### 9.4 隔离与工作区

| 后端 | 用法 | 适用 | 备注 |
|---|---|---|---|
| worktree | 每个 Task/Attempt 从集成分支创建 worktree 与分支 | git 仓库、本地 | 复用 DSH experimental worktree 思路；**Windows 上其 git 目录写授权受限，需由 Cairnline 的策略显式处理或改用容器后端** |
| snapshot 目录 | 非 git 工作区：首次快照 + 增量变更日志 | 无 git 项目 | 仅作基线隔离与 diff，不提供分支合并 |
| container（**M3 必选**） | 每工人一个容器，挂载工作区副本 | 默认强隔离后端、不可信代码 | **M3 退出条件之一（ADR-0004）**：容器运行时引导、镜像/根文件系统模板、启动器与校验清单随 Cairnline **安装在自身目录内**（如 `$DSH_HOME/cairnline/runtime/`），不把"用户全局预装 Docker"当作前提；平台不支持时明确 `blocked`，不静默降级 |
| in-place（显式） | 直接在会话目录执行 | 只读巡检、用户明确要求 | 需策略允许；不并行写 |

- **强隔离随安装包交付（M0 定案）**：M3 起 container 为必选后端并成为不可信代码的默认隔离路径；worktree / snapshot 只作为显式策略允许的降级。安装器负责校验运行时与模板哈希，升级与插件同版本发布。
- **工件仓库**：内容寻址（sha256），保存证据、补丁、报告、大输出；事件只引用哈希。设保留期与大小配额，过期清理可配（解决 DSH 日志只增不删的问题，但只清理 Cairnline 自己的工件）。
- **工作区回收**：Attempt 结束即释放租约；worktree 归档后可清理；分支与提交保留。

### 9.5 Context Compiler & Token Accounting

**精确计量**

- 提供 `TokenizerAdapter`（按 provider+model）：优先模型自带计数/分词；不可得时用可再分发的 tokenizer 适配器；再不可得回退启发式并明确标注"approx"。
- 校准集：CJK 段落、JSON Schema、代码、对话混合样张；目标：受支持路由误差 ≤ 3%，全部路由误差 ≤ 10%。
- 图片、缓存读写、工具 schema 的结构开销分别计价；预算与熔断使用同一口径。

**上下文编译器**（在 `system-prompt/assemble` 与 `agent/pre-step` 阶段提供确定性组装）

1. **收集候选**：静态系统核心、策略摘要、任务简报、Plan/Task 状态、Handoff、检索到的记忆、候选 skill、候选工具 schema、近期原文。
2. **打分**：按角色、任务阶段、相关度（关键词 + 向量）、新鲜度、来源可信度排序。
3. **分配预算**：默认静态区 ≤ 40%、动态区 ≤ 40%、保留余量 ≥ 20%（按模型窗口与策略可配）；各 section 有上下限。
4. **稳定排序以利缓存**：前缀最稳定（系统核心、策略、常驻工具）→ 半稳定（任务简报、Plan）→ 易变（检索记忆、工具返回、近期原文）放最后。
5. **渲染与审计**：记录每个 section 的入选原因、token 估算与版本，便于回放与调优。

**渐进披露**

- **工具**：默认只登记"核心工具集"（文件、shell、任务、问人、评估相关）；其余工具以紧凑索引（名称 + 一行用途 + 标签）检索，命中后才注入完整 schema。若某来源（如 MCP）不支持延迟加载，则用单一网关工具或 PTC 注册表承载其子调用，并保留调用记录。目标：无关会话常驻工具定义从 115 降到 ≤ 45。
- **技能**：目录只保留名称 + 一句描述 + 标签；正文按需加载，按内容哈希缓存与版本化；正文变化时给模型失效通知；正文大小上限可配。
- **记忆**：检索片段纳入动态区，默认上限 ≤ 窗口的 10%。

**结构化 Compaction 后端**（实现 DSH `CompactionEngine` seam，替换默认 `compaction-basic`）

- 触发条件沿用 token 计量与压力阈值；替换的是"摘要什么"。
- 产物 = **模型撰写的结构化交接**（目标、约束、已完成、未决、决策及理由、文件/命令状态、下一步、陷阱）+ **机器派生事实**（工作区 diff stat、最近测试结果、任务板状态、预算余额）+ **证据引用**（seq、工件哈希）。
- 保留策略：近期尾部逐字保留；更早内容只保留检查点与可检索引用（模型可用会话查询工具按 seq 取回原文）。
- 继续满足 DSH 的配对边界、稳定表面校验、缩减验证与事务标记对约束。
- 缓存影响：检查点会失效其后的前缀；编译器把易变内容后置以减少失效频率。

### 9.6 Memory Service

- **统一 seam**：`remember / recall / forget / consolidate`，与具体存储解耦。
- **记录模型**：scope（mission / project / global）、kind（episodic / semantic / procedural / preference）、content+summary、refs、来源、置信度、重要度、时间戳、可选过期。**凭据、密钥、一次性令牌绝不入库**，写入前做敏感信息检测与拒绝。
- **写入管线**：候选抽取（显式工具调用优先，自动抽取默认保守且需标明来源）→ 脱敏检查 → 去重（哈希 + 近邻）→ 冲突检测（同主题不同断言并存并标冲突）→ 落库 → 可选人工审核（仅 global 域默认要求）。
- **检索**：混合（关键词 BM25 + 向量 + 近期 + 重要度）+ scope 过滤 + 预算截断；返回带来源引用，模型可追到原文。
- **嵌入与检索（M0 定案，ADR-0003）**：**默认自带本地小型嵌入模型**——多语言（中英优先）、量化、离线运行，随安装包分发，不依赖联网或用户自备密钥；与 SQLite FTS5 组成混合召回（向量索引用 sqlite-vec 或等价本地方案）。**同时支持外部 embedding API 适配器**（OpenAI 兼容等，端点/模型/维度可配），按配置切换；外部密钥由凭据代理管理、不进提示。具体本地模型在 M3 由基准确认并记录许可证复核结果。另提供 memcore 桥与只读导出供评测。
- **维护**：衰减、合并、遗忘（支持按 scope/来源删除）、导出/导入；所有删除留审计（不留内容）。

### 9.7 Policy, Approvals & Security

**决策模型**：`allow | ask | deny`，附 `obligations`（如"以 workspace-write 沙箱运行""凭据脱敏""只读"）。规则匹配：工具名、参数谓词（路径前缀、域名、命令模式、目标主机）、上下文（mission、任务类型、工人角色、风险级）。

**默认策略基线（随 bundle 交付，可覆盖）**

- 评估器与会话审阅者只读；不能写文件、不能发起外部写。
- 工人不得推送到受保护分支；合并只能经合并队列。
- `web_fetch` 拒绝 loopback、私有地址段、链路本地与云元数据地址；重定向逐跳校验；DNS 解析结果参与判定（缓解 DNS rebinding）。
- 任何写入系统目录、凭据存储、SSH 密钥目录的请求一律 ask 或 deny。
- 机密只出现在 host 侧，不进入提示、日志、证据。

**授权（Grants）**

- 审批增强：请求携带工具名、参数摘要（人类可读的要点 + 哈希）、风险解释、影响范围；响应除 allowed-once 外支持"本 mission 内记住此类参数"。
- Grant = 规则 + 作用域（mission/task/attempt）+ 次数 + 过期 + 签发者 + 理由；匹配按参数摘要，参数不同仍需新审批。
- 可列举、可撤销；撤销立即生效并写审计事件；恢复后仍有效（区别于 DSH 待处理审批仅进程内）。

**委派衰减**：子 worker 获得父级能力的子集；创建时显式声明所需能力（文件写范围、网络域、工具集、凭据引用）；越权请求走 `ask` 或直接 `deny`。根的能力变更不自动下传。

**凭据代理**：工具声明所需凭据引用；host 在调用边界解析并在最后一步注入，向模型与子进程环境只暴露占位名或短期令牌；日志、提示、证据输出做密钥扫描与脱敏。

**Hook 增强**：在 `tools/pre-execute` 之上提供"可审计的输入改写"（改写结果在执行前落日志，呈现与实际一致）与运行级硬停；支持 command/http/内嵌 prompt 形态。与 Claude Code/Codex 钩子的兼容桥接作为可选包。

**威胁模型（摘要）**

| 威胁 | 场景 | 缓解 |
|---|---|---|
| 提示注入 | 仓库内容/网页指令模型外泄凭据或越权 | 策略拒绝高危动作、凭据不外露、评估器只读、来源标注、网络出口白名单 |
| 越权文件写 | 工人写到工作区之外 | 工作区隔离 + 路径策略 + 沙箱后端；额外写根仅授予明确路径 |
| 数据外泄 | web_fetch / 子进程把数据带出 | 出口白名单、deny 内网与元数据、敏感内容检测、审计 |
| 供应链 | 依赖/插件/发布被投毒 | 锁文件、依赖许可证与来源审查、npm provenance、维护者 2FA、可复现发布、插件能力清单 |
| 成本失控 | 循环/并行工人烧钱 | 预留账本、硬上限、轮次/墙钟、异常检测 |
| 结果污染 | 过期工人提交或与主分支冲突 | 租约 + 围栏令牌 + 合并队列门禁 |
| 评估被收买 | 被审对象同时写评估证据 | 评估器独立上下文与只读权限；证据哈希；关键判定抽样人工 |
| 误以为安全 | 把 Cairnline 当内核沙箱 | 文档明示残余风险；不可信代码推荐容器后端 |

**明确局限**：Cairnline 不提供内核级隔离；其强度取决于所选 DSH 沙箱/进程后端。Windows 上文件策略仍是 `partial`；网络与进程约束依赖本层守卫与容器后端，非全部拦截。

### 9.8 Eval, Observability & Learning

**指标**（均按任务与聚合两级）

**评估器与模型策略（M0 定案，ADR-0005）**

- **默认分离**：评估器使用独立的 provider / model 配置（`evaluator.route`），与执行工人模型无关；rubric / judge 与执行上下文隔离，避免"自己批改自己的作业"。
- **可手动统一**：配置 `evaluator.mode: unified` 可让评估器改用与执行相同的模型；该选择记入 mission 元数据与评测报告，保证可复现与可比性。`separate` 仍是默认。
- **只读与归属**：评估器默认无写工具，只能只读访问工作区、证据与任务上下文；评估费用记入 mission 内的评估子账户（见 9.2）。

| 指标 | 定义 |
|---|---|
| 任务成功率 | 通过全部 required criteria 的 mission / 总 mission |
| 假完成率 | 模型自称完成但评估失败的比例 |
| 崩溃恢复率 | 强杀后可自动恢复到完成/明确阻塞的比例；恢复耗时 |
| 人工干预 | 每任务的人类消息、审批、升级次数 |
| 成本 | 每完成任务 token 与货币花费；相对 vanilla DSH 的比值 |
| 上下文效率 | 每步提示 token、工具定义常驻量、压缩次数、检查点信息保留率 |
| 可靠性 | 工具错误率、重试次数、重复副作用次数、租约抢占次数 |
| 吞吐 | 并行任务数、串行段（合并队列）耗时 |
| 安全 | 策略拒绝/审批通过率、越权尝试、敏感信息泄露检出数 |

**Eval harness**

- 夹具：任务描述 + 初始工作区（git 仓库模板）+ 验收标准 + 预算 + 期望安全约束；跑在隔离目录，不触网或只连 mock。
- 判分：确定性检查为主，LLM judge 须固定模型版本并记录理由；同一任务可多次重复估计稳定性。
- 对照：同夹具分别跑 vanilla DSH 与 Cairnline（各配置档），输出差异报告；CI 以阈值做回归门禁。
- 回放：对可录制流使用 `dsh-llm-replay`；会话日志与会话查询用于事后归因。

**学习闭环**

失败 → 归类（规格误解 / 计划缺陷 / 工具误用 / 上下文丢失 / 策略阻断 / 评估歧义）→ 生成提案（新 eval 用例、skill 草稿、策略规则、上下文分配调整）→ 人工评审 → PR 合入 → 重新评测。默认不自动生效；所有提案带证据与被修改对象的版本。

### 9.9 Web 面板（薄）

- Mission 看板：阶段、计划 DAG、任务板、租约/工人、恢复事件。
- 预算：实时余额、账本流水、超限原因。
- 证据与评估：按验收标准展示证据、判分与哈希。
- 授权：待审批、有效 Grant、历史；一键撤销。
- 记忆与评测：浏览/删除记忆条目；评测报告与趋势。
- 实现为客户端 slot 插件；核心能力（含审批）在 UI 不可用时通过 CLI/文本问题可用。

---

## 10. 关键流程

### 10.1 正常路径

1. 用户（或 schedule）创建 Mission：目标、验收标准、预算、策略（可继承默认）。
2. 武装 → 协调者产出或接受 Plan → `running`。
3. 编排器按 DAG 认领就绪任务 → 分配工人与工作区 → 租约落盘。
4. 工人运行（DSH 会话）；预算逐调用预留/结算；上下文由编译器组装；高危动作经策略。
5. 工人提交：交接简报 + 工作区提交 + 证据 → 进入验证。
6. 评估器按 criteria 跑确定性检查/评审 → 写 Evaluation 与 Evidence。
7. 全部任务 done 且聚合 pass → `completed`；用户看到报告。中途任何失败按 9.3 分类处理。

### 10.2 崩溃恢复

1. Host 重启；Cairnline 扫描未终结 mission，获取 leader 锁。
2. 从事件日志重建投影并与 SQLite 对账；校验检查点引用。
3. 回收过期租约：相关 Attempt 标 `orphaned`，对应 Task 回到就绪（受 maxAttempts 限制）。
4. 效应清扫：未决 intent 按幂等性决定可重试 / 标未知 / 补偿；未知进入人工问题。
5. 预算对账：释放过期预留，记录对账事件。
6. 生成"恢复简报"（发生了什么、当前状态、未决效应、下一步），以新 Attempt 续跑或置 `blocked(needs-human)` 说明所需输入。
7. 全程记 `mission.recovered`（含恢复耗时与原因）供指标使用。

### 10.3 预算超限 / 模型不可用

- 硬上限命中：立即拒绝新准入；取消进行中的调用；mission → `blocked(budget-exhausted)`，保留现场与可导出的账本。
- 软阈值命中：通知；仅在策略允许时切换到更便宜的路由（记录切换事件并对新路由重新计量）。
- 提供方不可用：transient 重试（有界）→ 耗尽后若配置了备用路由且策略允许则切换，否则 `blocked`；绝不静默无限重试（修正 DSH always 模式的问题）。
- 摘要/评估模型不可用：失败明确上抛，不以"看起来完成"收尾。

### 10.4 多工人并行与合并

- 集成分支作为基线；N 个工人各自 worktree 分支。
- 完成顺序 → 合并队列逐个 rebase → 确定性检查 → 通过则前进；失败则回退该次合并并把原因作为证据返工。
- 冲突 → 生成冲突解决任务（受限预算、只能读冲突文件）→ 成功则回到队列，否则人工介入。
- 被抢占的老工人后续提交被围栏拒绝，其工作区保留供取证或复用。

### 10.5 上下文压力

- 计量逼近阈值 → 先调用确定性修剪（超大工具结果）→ 仍超 → 结构化 checkpoint 替换最旧的平衡范围 → 校验缩减 → 继续。
- 系统提示与工具区也纳入预算分配；若不可分单元仍超限，明确报告"需要更大窗口模型或提高预算"，而不是无限重试。

### 10.6 危险操作与授权

1. 工具调用进入 `tools/pre-execute` → 策略匹配 → allow / ask / deny。
2. ask：生成增强审批请求（参数要点、原因、范围、可选"本 mission 记住"）。
3. 批准 → 写 Grant 与审计事件 → 放行本次（及符合 Grant 的后续调用）。
4. 委派：子工人调用时匹配"子集能力 + 父级 Grant + 子级附加约束"；不自动扩大。
5. Grant 过期/用完/被撤销 → 回到 ask 或 deny。

---

## 11. 与 DSH 的集成契约

### 11.1 使用的扩展点（替换而非补丁）

| 需求 | DSH 机制 | Cairnline 做法 |
|---|---|---|
| 记日志 | Session 事件 | 以自己的事件日志记录任务域事实；引用 `sessionId + seq`，不复制对话 |
| 拦截工具 | `tools/pre-execute` waterfall + monotonic guards | 策略决策、账本预扣、效应 intent |
| 环绕执行 | `tools/execute` | 计费、超时、工具调用计数 |
| 步骤前 | `agent/pre-step`、`agent/request` | 预算准入、上下文编译器注入 |
| 步骤/轮次结束 | `agent/turn-stopping`、`agent/error` | 轮次预算熔断、恢复检查点 |
| 压缩 | `ctx.compaction` 后端接口 | 结构化 checkpoint 后端（替换 basic 后端） |
| 计量 | `ctx.tokenMeter` | 注册精确 tokenizer provider |
| 系统提示 | `ctx.systemPrompt` sections | 策略摘要、任务简报、技能目录（紧凑） |
| 工具注册 | `ctx.tools` | 核心集 + 索引；延迟加载由 seam 的 `deferLoading` / PTC 承载 |
| 技能 | skill provider 接口 | 紧凑目录、按需正文、版本化 |
| 长任务续跑 | `ctx.goals` + 事件 | 外置 Mission 状态机；可复用 Goal 状态词汇 |
| 子代理 | `ctx.subagents.registerProvider` | 工人 provider（进程内 / 子进程 / 容器），容量与命名沿用 |
| 后台任务 | `ctx.jobs` | 注册持久化 provider（对标进程内 `jobs-local` 的缺口） |
| 定时 | `ctx.schedule`、`ctx.tools`（schedule_*） | Mission 模板化调度；只读巡检默认策略 |
| 审批 | `ctx.approval` / `ctx.userQuestions` | 增强请求内容、Grant 存储与撤销（在既有 seam 之上加一层记录） |
| 沙箱 | `ctx.sandbox` / `ctx.subprocess` / `ctx.fs` | 选择后端；策略与守卫 |
| 联网 | `ctx.web` 提供方/工具 | 出口策略、SSRF 防护、审计 |
| UI | client slots | 面板与看板 |

### 11.2 兼容策略

- **版本钉住**：每个发布声明已验证的 DSH 版本范围（`engines.dsh` 等）；rc 期按精确版本验证，进入稳定后放宽到兼容区间并维护矩阵。
- **特性探测优先**：启动时检查所需 seam 是否存在与版本；缺失则明确降级或拒绝加载，而不是运行时崩溃。
- **零就地修改**：不触碰安装目录、不改 `node_modules`、不 patch 已发布文件。既有 purge 类补丁由用户自行管理；Cairnline 与之共存的前提是职责不重叠（purge 管指令权威，Cairnline 管策略执行）。
- **CI 冒烟**：`windows-latest` + `ubuntu-latest`；至少覆盖"装最新 rc / 最新稳定版 + 启用 bundle + 跑最小 mission 夹具"。
- **配置**：bundle 提供默认值；用户在 profile `cordis.patch.yml` 覆盖；配置 schema 版本化并提供迁移。

### 11.3 术语对齐

沿用 DSH 已有词汇：Session、Turn、Step、ToolStep、Agent、Subagent、Goal、Approval、Sandbox、Compaction、Waterfall、Monotonic guard。Cairnline 新增词汇（Mission、Plan、Task、Attempt、Worker、Lease、Checkpoint、Evidence、Grant、Effect）在文档中保持单一含义。

---

## 12. 非功能需求

| 类别 | 要求 |
|---|---|
| 持久性 | 已向调用方确认的事件在崩溃后不丢（先落盘后确认）；RTO：典型单机 mission 重启后 30s 内完成对账并给出状态；RPO：0（已确认事件） |
| 性能开销 | 编排/账本相对模型时延可忽略；单步上下文编译附加延迟目标 < 50ms；台账写入批量 + fsync 摊薄 |
| 规模（单机） | 单 mission 任务数 ≥ 500 的分页可用；默认并发工人 ≤ 8（与 DSH subagent 容量一致，可配）；事件重建 10 万条量级可用 |
| 可移植 | Windows 一等公民（开发者在 Windows）；macOS/Linux 支持；容器后端为可选 |
| 兼容 | 不要求修改 DSH；可与现有 profile 插件共存；退出后不遗留不可清理的锁或租约 |
| 隐私 | 记忆/证据可导出可删除；默认不外发遥测；凭据不入库不入提示 |
| 安全 | 默认拒绝高危动作；发布带来源证明；依赖许可证白名单 |
| 可用性 | 阻塞必须给出可读原因与下一步；所有失败可定位到事件与证据 |

---

## 13. 分发、仓库与许可

### 13.1 许可

- **项目代码与文档**：MIT，版权行 `Copyright (c) 2026 Cairnline contributors`（最终名称确定后替换）。SPDX 标识符写进每个包的 `package.json`。
- **上游兼容性**：DSH 本身为 MIT（Copyright (c) 2026 DeepSeek）。Cairnline 作为下游插件依赖 DSH 包，不再分发其源码；若复用任何 DSH 代码片段，保留其版权与许可声明，并在 `NOTICE` 注明。
- **贡献者协议**：采用 DCO（每次提交 `Signed-off-by`），不要求 CLA；贡献即按 MIT 许可入站=出站。
- **依赖政策**：核心包允许 MIT / Apache-2.0 / BSD-2/3 / ISC；弱 copyleft 仅可作为可选外部适配器且不进核心分发；引入新依赖需说明理由、许可证与体积。CI 跑许可证扫描与 SBOM 生成。
- **商标**：项目名与 logo 不授予商标许可；不得暗示 DeepSeek 官方背书。README 明确"非官方社区项目"。

### 13.2 仓库结构（规划）

```
cairnline/
├─ LICENSE                     MIT
├─ README.md                   英文为主；README.zh.md 同步
├─ CONTRIBUTING.md             本地开发、提交规范、DCO、评审流程
├─ CODE_OF_CONDUCT.md          Contributor Covenant
├─ SECURITY.md                 漏洞私下报告流程与时限
├─ GOVERNANCE.md               维护者制 + 懒共识 + RFC 流程
├─ ROADMAP.md                  指向 docs/design 与里程碑
├─ CHANGELOG.md                Changesets 生成
├─ docs/
│  ├─ DESIGN.md                本文件（设计真源）
│  ├─ adr/                     架构决策记录（每项替换/偏离需 ADR）
│  ├─ user/                    安装、配置、概念、操作手册
│  └─ compatibility.md         DSH 版本矩阵
├─ packages/                   pnpm workspace，每子目录一个 DSH 插件/库
├─ evals/
│  ├─ tasks/                   夹具与验收标准
│  ├─ fixtures/                录制流、仓库模板
│  └─ reports/                 CI 生成的对比报告（不提交大文件）
├─ examples/profiles/          可直接套用的 cordis.patch.yml 片段
├─ scripts/                    构建、发布、许可证检查（实现阶段）
└─ .github/
   ├─ workflows/               ci.yml、eval.yml、release.yml、codeql.yml
   ├─ ISSUE_TEMPLATE/          bug / feature / rfc
   └─ dependabot.yml
```

### 13.3 发布

- **包**：按 9.1 的包划分发布到 `@cairnline` scope（发布时注册）；另发一个 `bundle` 包名即安装入口。
- **安装方式**：作为 DSH profile bundle 通过插件管理器安装；文档给出"不改全局安装"的标准步骤与回滚方法（恢复到备份的 profile 配置）。
- **版本**：0.x 阶段以 alpha / beta / stable 三通道；预发布用 `-alpha.N` / `-beta.N`；破坏性变更走 minor（0.x 语义）并附迁移说明。
- **流水线**：PR → 类型检查/单测/许可证检查/最小冒烟；主干 → 构建 + 发布到 npm（GitHub Actions trusted publishing + provenance）；tag → GitHub Release 附带 CHANGELOG 与 SBOM。
- **安全发布**：维护者启用 2FA；发布仅由 CI 在受保护 tag 上执行；撤销与安全公告流程写入 SECURITY.md。

### 13.4 社区

- Issue 模板要求：DSH 版本、Profile、最小复现、日志（脱敏）。
- RFC：会改变公共接口、策略默认值或安全边界的提案先过 RFC；ADR 记录已定决策。
- 治理：维护者制，重大决定懒共识（7 天无反对）；贡献者通过持续贡献晋升。
- 文档：README 给出 30 秒理解、5 分钟跑通一个受保护的 mission、与 vanilla DSH 的对比数据来源。

### 13.5 建库记录

- M0 已完成命名查重并创建公开仓库 **`https://github.com/SpringEcho/cairnline`**（MIT）。首次提交只含治理与设计文档（README、LICENSE、DESIGN、ADR、CONTRIBUTING、SECURITY 等），不含实现代码。
- 后续每个里程碑以分支 / PR 交付，经评审与 CI 后合入 `main`；预发布 tag 与 CHANGELOG 同步；分支保护、Discussions 等仓库设置在 M1 启动时补齐。

---

## 14. 里程碑与退出标准

> **2026-12-20 修订（ADR-0010）**：原 M1 退出标准中未达成的项（技能目录渐进披露、精确 tokenizer 与 ≤3% 误差验收、真实 vanilla DSH A/B 基线、成本账）已正式转为 **M2 强制门禁**；M1 收口为 **M1.1 usable（`0.1.1-alpha.0`）**，不宣称 G1–G8 达成。下表 M1/M2 行按此更新，原 M0 冻结的目标本身不变。

| 里程碑 | 名称 | 关键交付 | 退出标准 |
|---|---|---|---|
| **M0** | 设计冻结 | 本设计评审通过；命名查重定案（Cairnline）；许可证/依赖/治理政策确认；公开仓库与 ADR-0001..0008 建立 | 评审意见清零；范围冻结；本文件标为 Frozen v1.0；仓库首提交完成 |
| **M1** `0.1.0-alpha` / `0.1.1-alpha.0` | 快赢基础（M1.1 usable） | 实际交付：JSONL 真源 + SQLite 投影、预算账本/熔断/aux 上卷/人工恢复 CLI、CJK 感知估算 + 适配器、fail-open 工具渐进披露、审批记忆、SSRF 守卫、11 个确定性回归夹具、可安装 bundle；技能目录仅库级 | **已收口为 M1.1 usable（部分范围）**：可安装、39 测试与 11 夹具通过、CI 双平台绿、文档如实标注范围。原“精确计量/技能接线/真实 A/B/成本账达标”按 ADR-0010 转入 M2 门禁，不再作为 M1 完成条件 |
| **M2** `0.2.0-alpha` | Mission Runtime + M1 门禁收口 | 先完成 ADR-0010 四项门禁（技能目录渐进披露接线；精确 tokenizer + 误差验收；真实 vanilla DSH A/B 基线含 ≥40 万 token 长会话 + auto-review 与大 MCP 场景；成本账 + `mission:<id>:total` 父账户）；再做 Mission 持久化、状态机、Plan、评估器、恢复器、结构化 compaction 后端、基础看板 | **ADR-0010 四项门禁全部有可复现证据**；强杀 Host 后可自动恢复到可继续状态并完成示例任务；假完成率有度量；完成必须带证据 |
| **M3** `0.3.0-beta` | 持久编排 | 持久工作流、任务板租约与围栏、Handoff、worktree 工人隔离、合并队列、冲突任务、**容器后端（必选，强隔离随安装目录自包含交付）**、本地小模型嵌入 + 外部 API、首批非 DSH worker 适配器 | 并行修复夹具通过：N 工人独立工作区、冲突可解、过期工人被拒；重启续跑成功；容器后端在无全局 Docker 的干净机器上随包可用，不可用时明确阻塞 |
| **M4** `1.0.0` | 记忆与学习 | Memory seam 与本地实现 + memcore 桥、评测回归门禁、失败→提案流水线、模型分层路由与降级、完整政策页面与文档 | 全部目标指标有基线对比；文档、贡献指南、兼容矩阵、安全公告流程就绪；至少 3 个外部贡献者合入 |

每阶段结束时公开一份"基线 vs Cairnline"的评测报告（可复现），作为"更强大"的证据。

---

## 15. 度量方法

- **基线**：在 M1 启动阶段选定 10–20 个任务夹具（覆盖 S1–S5），在 vanilla DSH 与目标配置上各跑 ≥ 3 次取中位数与分布。
- **对照维度**：完成率、假完成率、恢复成功率、人工干预、成本、上下文 token、延迟、并行吞吐、安全拒绝行为。
- **公平性**：同一模型版本、同一预算上限、同一温度/推理强度设置、同一机器类；tokenizer 差异在报告中标注。
- **不预填数字**：本文不承诺具体改进百分比，所有目标值在 M0 基线测量后写入 `evals/reports/BASELINE.md` 并由评审确认。

---

## 16. 风险与缓解

| 风险 | 影响 | 缓解 |
|---|---|---|
| DSH 处于 rc，接口漂移 | 插件失效 | 精确版本验证、特性探测、适配层隔离、CI 冒烟、语义化范围放宽仅在验证后 |
| 范围蔓延（五层同时做） | 做不完/质量低 | 里程碑闸门；M1 仅纯插件快赢；非目标清单 |
| 耐久性带来开销 | 每步变慢 | 事件批量与 fsync 摊薄；只在状态迁移与结算点强制落盘；基准守护 |
| 安全被高估 | 用户把 Cairnline 当沙箱 | 威胁模型与局限写入用户文档；默认策略保守；推荐容器后端处理不可信代码 |
| Windows 沙箱/ACL 差异 | 行为不一致 | Windows 为一等 CI 目标；worktree 授权问题在设计中标注；容器后端作为 Windows 强隔离路径 |
| Tokenizer 可获得性 | 计量误差 | 适配器可插拔；校准集；不可得时明确标 approx 并放宽预算阈值 |
| 插件生态冲突 | 既有 profile 失效 | 与 purge/memcore 等共存测试；职责不重叠；安装可回滚 |
| 学习闭环失控 | 自动改策略导致风险 | 提案制、人工评审、版本化、评测门禁 |
| 命名/商标冲突 | 返工 | M0 退出前查重；备选名已列 |
| 维护者负担 | 项目停滞 | 治理文档、模板、自动化、分阶段开放贡献面 |

---

## 17. M0 决策记录（已定案）

下列决策已冻结并分别记录为 ADR（见 `docs/adr/`）；除非新 ADR 显式取代，不再重开讨论。

| # | 问题 | 决定 | ADR |
|---|---|---|---|
| 1 | 名称 / scope / 归属 | 定名 **Cairnline**（cairn 路标石堆 + line 路线）。原名 Marathon 的 `dsh-marathon` 已被占用，弃用。GitHub：`SpringEcho/cairnline`；npm scope：`@cairnline/*`（查无占用，发布时注册；若被抢注则回退到 `cairnline-harness` / `dsh-cairnline` 单包名，当前均空闲） | ADR-0001 |
| 2 | 本地存储 | **JSON 事件日志 + SQL**：每个 mission 的 JSONL 事件日志为唯一真源（只追加、可读、可 diff、可重建），SQLite（WAL）仅作派生投影/索引/租约/账本查询。投影可随时丢弃重建；崩溃后以日志为准对账 | ADR-0002 |
| 3 | 向量检索 | **默认内置本地小型嵌入模型**（多语言、量化、离线、随安装包分发，无需联网或密钥）+ SQLite FTS5 混合召回；**同时支持外部 embedding API 适配器**（OpenAI 兼容等），按配置切换；外部密钥走凭据代理 | ADR-0003 |
| 4 | 容器后端 / 强隔离 | **M3 必选**，不是预览。强隔离自包含：容器运行时引导、镜像/根文件系统模板、启动器与校验清单放在 Cairnline **安装目录内**随包交付，不要求用户全局预装 Docker；平台不支持时明确 `blocked`，不静默降级为弱隔离。worktree / snapshot 仅作显式允许的降级 | ADR-0004 |
| 5 | 评估模型与预算归属 | **默认分离**：评估器使用独立 provider/model（`evaluator.route`），可手动切到与执行相同模型（`mode: unified`），切换记入 mission 元数据与评测报告。**预算**：mission 总额内设执行子账户（默认 85%）与评估子账户（默认 15%，可配）；评估费用记入评估子账户并上卷 mission 总额；评估子账户耗尽 → `blocked(evaluator-budget-exhausted)`，执行方不得挪用 | ADR-0005 |
| 6 | 非 DSH agent 后端 | **一等支持**：`WorkerAdapter` 抽象，DSH 进程内 subagent 为参考实现；外部后端（ACP、Codex CLI、Claude Code CLI、其他 agent harness）作为黑盒工人接入，按能力声明降级，连续性由 Handoff + 工作区检查点保证，同样受租约/围栏、预算、效应账本与评估器约束 | ADR-0006 |
| 7 | 工作流引擎选型 | **自研最小持久状态机**，真源为自身事件日志，只借鉴 DSH workflow 语义，不依赖实验包；M2 前若发现复用更优须以新 ADR 说明 | ADR-0007 |
| 8 | 能力清单 / 权限 | M1 先以默认策略 + 工具声明（`sideEffect` 等级、所需凭据/能力）落地；M2 形式化为随插件声明的 capability manifest 并由策略强制；委派严格衰减 | ADR-0008 |

**Post-M0 待定（不阻塞 M1）**：默认嵌入模型的具体选型与许可证复核（M3 基准确认）；容器运行时的具体实现与各平台可用性矩阵（M3 前完成）；商标正式检索（M1 前做基础查询）；首批外部 worker / embedding 适配器的优先级（按社区需求，M3 起）。

---

## 18. 附录

### A. 配置示意（概念草稿，非最终字段）

```yaml
# docs 用示意：展示配置面，不是可运行配置
cairnline:
  storage: { home: "$DSH_HOME/cairnline", event_log: jsonl, projection: sqlite }
  budgets:
    mission_default: { tokens: 2_000_000, cost_usd: 20, wall_minutes: 480, tool_calls: 2000, rounds: 60 }
    split: { execution: 0.85, evaluation: 0.15 }
    soft_ratio: 0.8
  context:
    compiler: { enabled: true, static_ratio: 0.4, dynamic_ratio: 0.4, memory_ratio: 0.1 }
    tools: { mode: progressive, core: [read, edit, pwsh, todo, present, ask_user] }
    skills: { catalog: compact, load: on_demand, max_body_tokens: 6000 }
    compaction: { backend: checkpoint-v2, keep_recent_turns: 6 }
  policy:
    rules: default            # 随包基线
    remember_grants: true
    ssrf_guard: true
  workers:
    isolation: container      # M3 起默认 container（随安装目录交付）；worktree | snapshot | in-place 仅显式降级
    max_concurrent: 8
    lease: { ttl_seconds: 120, heartbeat_seconds: 30 }
    adapters: [dsh-in-process, acp, codex-cli, claude-code-cli]
  evaluator:
    mode: separate            # separate（默认）| unified（手动统一模型）
    route: { provider: PLACEHOLDER_PROVIDER, model: PLACEHOLDER_MODEL }
    read_only: true
  memory:
    adapter: local            # local | memcore
    embedding: { provider: bundled-local, external: { api: PLACEHOLDER_EMBEDDING_API } }
    scopes: [mission, project, global]
  eval:
    suite: evals/tasks
```

### B. 决策记录索引

- ADR-0001 采纳本设计与项目命名：叠加层不 fork；定名 Cairnline（`docs/adr/0001-adopt-design-and-name.md`）。
- ADR-0002 本地存储：JSONL 事件日志为真源 + SQLite 派生投影。
- ADR-0003 向量检索：内置本地小模型嵌入 + 外部 API 适配器。
- ADR-0004 隔离：M3 容器后端必选，强隔离随安装目录自包含交付。
- ADR-0005 评估器：默认模型分离、可手动统一；执行/评估双子账户预算归属。
- ADR-0006 异构工人：一等支持非 DSH agent 后端（WorkerAdapter）。
- ADR-0007 编排引擎：自研最小持久状态机。
- ADR-0008 能力清单与委派衰减。

### C. 参考（基线 DSH 0.3.0-rc.2 安装内文档）

- `docs/architecture.zh.md`、`docs/agent-lifecycle.zh.md`、`docs/tool-execution-pipeline.zh.md`
- 包 README"已知限制"：dsh-compaction-basic、dsh-token-meter、dsh-goal-round-driver、dsh-tool-ralph、dsh-workflow、dsh-agent-team、dsh-jobs-local、dsh-schedule、dsh-sandbox、dsh-sandbox-local、dsh-sandbox-windows-acl、dsh-tool-web、dsh-web-fetch-http、dsh-user-approval、dsh-hook-protocol、dsh-tool-skill、dsh-session-query-sqlite、dsh-llm、dsh-llm-retry、dsh-workspace-changes、dsh-tool-present、dsh-experimental-worktree、dsh-tool-subagent、dsh-tool-subagent-control、dsh-ptc-runtime-node
- 上游仓库：`github.com/deepseek-ai/deepseek-harness`（MIT）

---

## 19. M1.1 实施注记（2026-12-20，不修改 M0 冻结决定）

> 本节记录实现相对 M0 设计的校准；决定细节见 [ADR-0009](adr/0009-m11-budget-rollup-and-emergency-limits.md) 与 [ADR-0010](adr/0010-m1-closure-and-m2-gates.md)，事故证据见 `docs/incidents/2026-12-20-cairnline-live-lockout-and-repair.md`。

1. **M1 已收口为 M1.1 usable（`0.1.1-alpha.0`，ADR-0010），不是 G1–G8 验收通过。** M1 内完成并通过本地测试：JSONL 真源 + SQLite 投影、预算账本与 LLM 预留/结算/aux 上卷、CJK 感知估算 + 适配器、工具渐进披露（fail-open deny-list）、策略规则与审批记忆、SSRF 守卫、确定性回归夹具。原 M1 退出标准中未达成的四项——技能目录渐进披露（仅库函数）、精确 tokenizer 与 ≤3% 误差验收、vanilla DSH 真实 A/B（含长会话 + auto-review）、成本账——已按 ADR-0010 **正式转为 M2 强制门禁**；独立评估器/Mission Runtime 仍属 M2。
2. **预算口径（ADR-0009，经 ADR-0011 修订默认执行方式；ADR-0014 增加官方价目表与 mission 父账户；覆盖 §9.2/ADR-0005 在 M1.1 的临时实现）**：`budget.mode` 默认 **`advisory`**——每次调用仍预留/结算并记账，限额/压力照常显示，但不拦截 `llm/stream`；只有显式 `budget.mode: enforce` 时才启用硬上限，届时默认应急限额 `tokensIn 100M / tokensOut 2M`、`<session>` 总额父账户 + `<session>:aux` 子账户（默认 20% 子限额）上卷生效，历史 aux 按 `:aux` 推断父子关系且不重写账本。硬拦截只发生在 `llm/stream` 预留，工具层永不因预算拒绝；调整限额只能由人运行 `scripts/budget-admin.mjs` 后重载。默认内置 DeepSeek 官方 CNY 峰谷价目表（`deepseek-flash`、`deepseek-v4-pro`；缓存命中/未命中输入与输出分开计价；`budget.pricing.holidays` 可配；`costMicros` 默认 micro-CNY，未知路由为 0）；`wallMs` 仍为仅展示指标（从账户创建起算），不是预留硬桶。`options.missionId` 可将 `session:<id>` 挂到 `mission:<id>:total`；Mission Runtime 的墙钟截止由调度器负责。
3. **工具渐进披露**：因 live 热加载事故，实现改为“已知非核心工具的 deny-list + host/agent 目录并集 + `tools/change` 刷新”的 fail-open 形态；这是对 §9.5“默认只暴露核心集”的低风险实现，但核心工具清单的完整性仍依赖配置与运行期目录观测，不能宣称对所有 DSH 版本免疫。
4. **M2 必须补齐的约束（ADR-0010 门禁）**：技能目录接线、精确 tokenizer 与误差验收、真实 vanilla DSH A/B 基线（含 ≥40 万 token 长会话 + auto-review 与大 MCP 场景）、成本账；显式 `mission:<id>:total` 父账户统一覆盖执行/评估/aux；费用与墙钟二选一（接线或明确标注未生效）；用真实基线重新设定默认阈值。四项门禁未满足前 M2 不得结项，也不得宣称 G2/G5/G7 达成。
5. **分发与仓库状态**：M1.1 修复改动只在提交推送并跑完 CI 后才算进入 `main`；事故修复前 `36c0b3c` 的 CI 绿不覆盖未提交改动。
6. **M2 进展（ADR-0011..0014）**：预算默认改为 advisory；G1（技能目录压缩，种子集 1150→396 token，按需加载已验证）与 G2（自适应校准，conversation 0.77% / auto-review 1.92% MAE）按所有者确认的 A 口径通过，自动 top-k 与精确 tokenizer 放未来版本；G3 已用单独官方 API key 完成真实 vanilla DSH vs Cairnline 基线（2.25M 字符长会话 + auto-review 最大请求 446,873/445,862 token；大 MCP 目录常驻工具 107→22），并已按官方 CNY 价目表算出正式成本 ¥1.139038；G3 尚缺恢复率与专门安全拒绝用例。G4a（官方价目表、成本报告）完成；G4b 的 `mission:<id>:total` 父账户账本 API + 插件 `missionId` seam 已完成并测试，待后续 Mission Runtime 实际接入。
7. **G3/G4 收口（ADR-0015）**：G3 补崩溃一致性恢复夹具（账本/会话/mission 预留进程死亡后由 JSONL 重建、orphan 释放、上卷恢复）3/3 通过（100%），安全拒绝夹具 4/4 通过（SSRF metadata/loopback/file/DNS-private、显式 deny 规则、ask 不静默放行）。G4 新增审计事件 `account.reparented`、`MissionBudgetCoordinator`（持久化 `missions.json` 会话→mission 绑定）、`cairnline_mission` 工具（create/bind/limits/status），插件在 `llm/stream` 自动解析 mission 绑定并把已/新会话挂到 `mission:<id>:total`；aux 经会话上卷、执行/评估子账户同一信封；重启后绑定仍解析（48/48 tests）。**G1–G4 四项 M2 门禁均按声明范围通过**；恢复率范围是账本/会话/mission 崩溃一致性，不是完整任务 checkpoint 引擎；完整 Mission Runtime（持久任务状态机、评估器、任务级恢复编排）是下一步主体。
8. **Mission Runtime 第一片（ADR-0016）**：`src/mission/runtime.js` 的 `MissionRuntime` 实现事件溯源（JSONL 单写者）Mission/Task/Attempt 状态机：`expectedRevision` CAS；Plan/DAG 校验与就绪；attempt `epoch` 围栏、租约/心跳；output/checkpoint/handoff 落事件；`recordEvaluation`（pass 必须有含 hash 的 evidence；fail 在 maxAttempts 内新 attempt 重试、耗尽则 mission failed）；全部 done/pass 后 verifying→completed；取消传播；`recoverOrphans` 从日志恢复并回收过期租约；可选接入 `MissionBudgetCoordinator`（create 打开 mission total，claim 绑定执行 session）。证据：`tests/mission.test.js` 6/6、`evals/suites/m2-mission.mjs` 4/4（报告 `m2-mission.{json,md}`）。仍为库级第一片：真实 DSH worker/evaluator 执行、Effect Ledger、handoff/context 重建、artifact/checkpoint 哈希校验、独立评估子账户保护、自动调度循环、合并队列/容器/HITL 尚未实现。
9. **Effect Ledger + MissionDriver（ADR-0017）**：`EffectLedger`（共享 Mission JSONL）记录 `intent/committed/failed/unknown/compensated`；`runToolEffect` 先写 intent 后执行，已 committed 幂等键不重复执行、unknown 拒绝重试；`recoverOrphans` 对 orphan attempt 对账（非幂等未决 → unknown；幂等/无副作用保持可重试；committed 不变）；`MissionRuntime.failAttempt` 处理 worker transient/permanent 失败；`MissionDriver` + `FunctionWorkerAdapter`/`FunctionEvaluator` 驱动 ready 任务 claim→worker.run→submit→evaluate→recordEvaluation，有限重试 transient/evaluator 异常，永久 worker 错误直接 mission failed。证据：`tests/effects-driver.test.js` 6/6、`evals/suites/m2-effects-driver.mjs` 4/4、`evals/reports/m2-effects-driver.{json,md}`；总测试 60/60。仍为进程内适配器：真实 DSH/ACP/CLI worker/evaluator 适配器、工具调用自动写入 EffectLedger、独立评估子账户预算保护、handoff/context 重建、artifact/checkpoint 校验、后台调度、合并队列/容器/HITL 未实现。
10. **ArtifactStore + 结构化 Handoff（ADR-0018）**：`ArtifactStore`（sha256 内容寻址、原子写入、去重、篡改检测）；`MissionRuntime({artifacts})` 在 submit 前校验 checkpoint 形态与 artifactRefs，在 evaluation 前校验 pass evidence 的 artifact 存在/哈希匹配（失败 `CHECKPOINT_CORRUPT`/`EVIDENCE_NOT_FOUND` 不改状态）；`buildHandoff`/`formatHandoff` 从上一 attempt 输出/checkpoint/handoff 与 evaluation 历史生成 schemaVersion 1 简报；`MissionRuntime.buildHandoffForTask` 只读查询；`MissionDriver` 在 claim 前取 handoff 传给 retry worker。证据：`tests/handoff-artifacts.test.js` 4/4、`evals/suites/m2-handoff-artifacts.mjs` 4/4、`evals/reports/m2-handoff-artifacts.{json,md}`；总测试 64/64。仍未实现：workspaceCommit 真实 git 校验、工件配额/保留期/加密/GC、真实 DSH/ACP/CLI worker/evaluator 适配器、自动工具→effect 拦截、独立评估子账户、后台调度、合并队列/容器/HITL。
11. **DSH Subagent 适配器（ADR-0019）**：`DshSubagentWorkerAdapter`/`DshSubagentEvaluator` 基于注入的 `subagents.startActivation` 与 parent agent：worker prompt 含 task+handoff，caller delivery，解析 structured/text 结果，非 completed 抛 `SUBAGENT_FAILED`，finally 始终 dispose；evaluator 解析 JSON verdict，pass 无 evidence 时用 ArtifactStore 存真实 artifact 或合成 sha256 evidence，invalid verdict 抛 `INVALID_EVALUATION`。证据：`tests/dsh-subagent-adapter.test.js` 4/4、`evals/suites/m2-dsh-adapters.mjs` 4/4、`evals/reports/m2-dsh-adapters.{json,md}`；总测试 68/68。用假 activation 服务验证 DSH 文档化形状，尚未在真实 DSH 宿主集成运行；child session 绑定 mission 预算、ACP/CLI/容器 adapter、自动工具→effect、评估预算保护、git 校验、配额/GC、后台调度、合并队列/HITL 未实现。
12. **Workspace Git 校验与 Artifact GC（ADR-0020）**：`verifyGitCommit(workspaceDir,commit)` 用 `git cat-file -e <commit>^{commit}`（argv 数组、拒绝 `-` 开头/空白/超长、5s 超时、无网络）校验真实 commit 对象；MissionRuntime 可选 `workspaceDir`/`workspaceVerifier`，submit 前无效 workspaceCommit 抛 `CHECKPOINT_CORRUPT` 且保持 active。`ArtifactStore` 增 `stats/delete/gc`（先按 maxAgeMs 过期，再按最旧优先裁到 maxBytes；dryRun 不删除；构造可设默认值）。**尚无引用图/钉住，调用方须保证不删除在用工件**；不校验 commit 与工作区 diff/文件一致。证据：`tests/workspace-gc.test.js` 3/3、`evals/suites/m2-workspace-gc.mjs` 4/4、`evals/reports/m2-workspace-gc.{json,md}`；总测试 71/71。
13. **自动工具→EffectLedger 拦截（ADR-0021）**：`createToolEffectInterceptor({runtime})` 可作为 DSH `tools/execute` 环绕层：按 exec sessionId 查 `findActiveAttemptBySession`，命中 active attempt 先 `beginIntent` 再 `next()`；成功 commit + resultDigest，`isError:true`/throw 写 failed 并原样返回/抛出；unknown/未决非幂等/已终态重放分别抛 `EFFECT_UNKNOWN`/`EFFECT_UNRESOLVED`/`EFFECT_REPLAYED` 且不执行；只读工具默认 none，其余保守 non-idempotent。MissionRuntime 新增 `attempt.session_bound`、`bindAttemptSession`、`findActiveAttemptBySession`；`DshSubagentWorkerAdapter` 自动绑定 `activation.childId` 到 active attempt。证据：`tests/tool-effect-interceptor.test.js` 4/4、`evals/suites/m2-tool-effects.mjs` 4/4、`evals/reports/m2-tool-effects.{json,md}`；总测试 75/75。**尚未挂进 live 插件 `tools/execute`（无 host-wide MissionRuntime/attempt 映射），也未在真实 DSH 工具流水线验证**；ACP/CLI/容器 adapter、评估预算子账户、artifact 引用钉住/自动 GC、后台调度/合并队列/HITL 仍未实现。
14. **插件级 MissionRuntime 接线（ADR-0022）**：`apply` 创建 `MissionRuntime({file: dataDir/mission/events.jsonl, budgetCoordinator})` 并注册 `ctx.on('tools/execute', createToolEffectInterceptor({runtime: missionRuntime}))`；仅 active attempt 绑定会话会被拦截，普通会话/只读工具直通。新增自有核心工具 `cairnline_workflow`（create/plan/arm/start/claim/submit/evaluate/status/cancel/recover/list）；`claim` 默认绑定调用 agent 的 sessionId 到 attempt 与 mission 预算信封。证据：`tests/plugin.test.js` 15/15、`evals/suites/m2-workflow-plugin.mjs` 4/4、`evals/reports/m2-workflow-plugin.{json,md}`；总测试 76/76。仅 FakeCtx/FakeSubagents 验证，尚未在真实 DSH 宿主 + 实 provider 跑端到端；评估器隔离/预算子账户、workflow 工具权限策略、后台调度、并行 DAG、引用钉住/自动 GC、ACP/CLI/容器 adapter、合并队列/HITL 未实现。
15. **执行/评估角色子账户（ADR-0023）**：opt-in `budget.roleBudgets`（默认 enabled=false，executionShare 0.85/evaluationShare 0.15）。启用且 mission 有显式 limits 时，coordinator 用 `splitLimits` 建 `mission:<id>:execution` / `:evaluation` 子账户并持久化 roleBudgets/roleAccounts；`bindSession` 按 role 挂父账户；mission total 仍为合计上界。`MissionRuntime.createMission({limits})`、`recordEvaluation(..., evaluatorSessionId)`、`bindRoleSession`、`DshSubagentEvaluator` 绑定 childId、`cairnline_workflow` create.limits/evaluate.evaluatorSessionId 已接线。证据：`tests/mission-role-budgets.test.js` 3/3、`evals/suites/m2-role-budgets.mjs` 4/4、`evals/reports/m2-role-budgets.{json,md}`；总测试 79/79。默认 advisory 下角色限额仅记账不拦（需 enforce）；评估预算耗尽自动 blocked、评估器权限隔离、workflow 授权策略、artifact pin/auto-GC、后台调度/合并队列/HITL、真实 DSH 宿主 + 实 provider 端到端未实现。
16. **预算耗尽自动阻塞 Mission（ADR-0024）**：`blockMissionForBudget` 将 running/paused/verifying mission 置 blocked 并保存 reason/details（持久化，终态/already-blocked 不覆盖，resume 清空）。插件 llm/stream 预留失败时解析 mission/role，evaluation → `evaluator-budget-exhausted`、否则 `budget-exhausted`，写 details 后仍抛原 `CAIRNLINE_BUDGET_EXHAUSTED`；修复 llm/stream 误把 role child 下 session 拉回 mission total 的 bug；workflow status 显示 blockedReason 并新增 resume；advisory 不阻塞。证据：`tests/budget-blocks-mission.test.js` 4/4、`evals/suites/m2-budget-blocks.mjs` 4/4、`evals/reports/m2-budget-blocks.{json,md}`；总测试 83/83。自动 unblock/重试调度、无绑定 session/非 llm-stream 拒绝路径不阻塞、评估器权限隔离、workflow 授权策略、artifact pin/auto-GC、后台调度/合并队列/HITL、真实 DSH 宿主 + 实 provider 端到端未实现。
17. **MissionSupervisor 调度 tick（ADR-0025）**：`MissionSupervisor({runtime,coordinator?,driver?,clock?,maxSteps?})`：`budgetRecovered` 仅对 blocked budget reason 且 details 有效、账户存在、bucket 无限或 remaining>0 返回 true；`tick` 先 recoverOrphans，再自动 CAS resume 可恢复预算 blocked mission，最后可选以 worker/evaluator 驱动 running mission；不自动提额、不解非预算 block/终态、per-mission 错误隔离；`start/stop` 可选未自动启动的 unref timer。修复 MissionDriver.recordEvaluation 未传 missionId 导致多 mission 同名 task id 串台。证据：`tests/mission-supervisor.test.js` 4/4、`evals/suites/m2-supervisor.mjs` 4/4、`evals/reports/m2-supervisor.{json,md}`；总测试 87/87。插件未自动启动定时器/无单写者锁、无自动提额/重试策略、评估器隔离、workflow 授权策略、artifact pin/auto-GC、并行 DAG/合并队列/HITL、ACP/CLI/容器 adapter、真实 DSH 宿主 + 实 provider 端到端未实现。
18. **cairnline_workflow 授权策略（ADR-0026）**：opt-in `mission.authorization`（默认 disabled）。启用后 `workflowTool.execute` 顶部调用 `assertWorkflowAuthorized`：绑定 execution 的 session 仅可 list/status/claim/submit；绑定 evaluation 的仅可 list/status/evaluate；未绑定 session 在 operatorSessions 为空时视为 operator，否则仅名单内为 operator，其余为只可 list/status 的 guest；`allowedRoles` 可按 action 覆盖；拒绝抛 `CAIRNLINE_WORKFLOW_FORBIDDEN` 且不改状态。证据：`tests/workflow-authorization.test.js` 3/3、`evals/suites/m2-workflow-auth.mjs` 4/4、`evals/reports/m2-workflow-auth.{json,md}`；总测试 90/90。配置级信任非真实用户认证；operator 用自身会话 claim 会变为 execution；工具可见性隐藏、其它工具细粒度 ACL、evaluator 只读能力约束、artifact pin/auto-GC、并行 DAG/合并队列/HITL、ACP/CLI/容器 adapter、真实 DSH 宿主 + 实 provider 端到端未实现。
19. **评估器只读工具隔离（ADR-0027）**：`mission.authorization.evaluationDeniedTools` 默认 `['write','edit','apply_patch','pwsh','bash','cua_run_code','cairnline_mission']`；`deniedToolsForAgent` 只对 evaluation 绑定会话返回 deny；`DshToolExposure.extraDenyForAgent` 使角色 deny 可覆盖 core/own 工具；`MissionBudgetCoordinator.onChange` 在 bindSession 后触发，插件接到 `exposure.refreshAll()` 即时重算 restriction。证据：`tests/evaluator-isolation.test.js` 3/3、`evals/suites/m2-evaluator-isolation.mjs` 4/4、`evals/reports/m2-evaluator-isolation.{json,md}`；总测试 93/93。仅为 DSH 可见工具 deny-list（非 OS/容器只读沙箱）、仅 evaluation 角色；artifact pin/auto-GC、并行 DAG/合并队列/HITL、ACP/CLI/容器 adapter、真实 DSH 宿主 + 实 provider 端到端未实现。
20. **ArtifactStore 引用钉住与 pin-aware GC（ADR-0028）**：`<dir>/pins.json` 持久化 `pin/unpin/isPinned/pins`（owner/reason/expiresAt）；活跃 pin 阻止普通 `delete`（`force:true` 强制删除并清 pin）与年龄/配额 GC（`skippedPinned`）；配额统计包含 pinned 字节，只淘汰未 pinned 的最旧工件；过期 pin 被裁剪；dry-run 正确统计含 pinned 的剩余字节。证据：`tests/artifact-pins.test.js` 4/4、`evals/suites/m2-artifact-pins.mjs` 4/4、`evals/reports/m2-artifact-pins.{json,md}`；总测试 97/97。尚未根据活跃 mission checkpoint/evidence 自动 pin/unpin，也无插件级定时 GC；结构化 compaction、基础看板、真实 DSH 宿主 + 实 provider 强杀恢复端到端仍是 M2 收口缺口。
21. **结构化 Compaction 摘要后端（ADR-0029）**：`buildStructuredCompaction` 确定性摘要（结构化交接段落+机器派生事实+证据去重+尾部 keepTail 逐字）；`cjkAwareCount` 预算，超 maxTokens 整段省略可选段落并保留强制事实/证据/尾部（overBudget 诚实报告）；`buildMissionCompaction(runtime,id,opts)` 收集任务/尝试/评估/证据不改 mission。证据：`tests/structured-compactor.test.js` 4/4、`evals/suites/m2-structured-compaction.mjs` 4/4；总测试 101。尚未注册为 DSH CompactionEngine seam、无 LLM 自由摘要/seq 查询集成。
22. **基础看板（ADR-0030）**：`buildDashboardState`（missions/tasks/attempts/evaluations、accounts、roleBindings、counts）、`renderDashboardHtml`（转义、无外部脚本、5s refresh）、`createDashboardServer`（localhost 只读 GET/HEAD、/api/state、404/405、close）；`scripts/dashboard.mjs --data-dir`。证据：`tests/mission-dashboard.test.js` 3/3、`evals/suites/m2-dashboard.mjs` 4/4；总测试 104。独立本地只读服务/CLI，未嵌入 DSH Web client slot，无认证/写操作/事件推送；真实 DSH 宿主强杀恢复端到端仍待做。
23. **并行 DAG MissionDriver（ADR-0032，M3 第一片）**：`MissionDriver.runParallel(missionId,{worker,evaluator,concurrency=4,maxSteps=200})` 有界并发 pipeline；复用 runtime 依赖门控与 claim/submit/evaluate/epoch/租约流程；按任务独立 sessionId（函数）、可选 workerIdFor；可重试错误换 epoch、单 pipeline 错误隔离、maxSteps 上限；返回 maxConcurrent/trace/错误计数。证据：`tests/parallel-driver.test.js` 4/4、`evals/suites/m3-parallel-driver.mjs` 4/4；总测试 110。尚未做 worker 独立 worktree/容器隔离、合并队列/冲突任务、跨进程锁、本地小模型/外部 API、非 DSH adapter、容器后端自包含交付。
24. **worktree 工人隔离 + MergeQueue（ADR-0033，M3 第二片）**：`WorktreeManager` 按 attempt 创建独立 git worktree/分支、提交/列表/移除；`MergeQueue` 在 integration worktree 串行 merge（--no-ff），冲突无 resolver 时干净 abort 并保留队首，resolver 编辑后完成 merge commit；`drain` 按 FIFO 继续。证据：`tests/worktree-merge.test.js` 4/4、`evals/suites/m3-worktree-merge.mjs` 4/4；总测试 114。尚未自动把并行 driver 接到 merge queue、冲突解决任务/HITL 自动编排、队列持久化/跨进程锁、容器后端、本地小模型/非 DSH adapter。
25. **MergeQueue 持久化 + 并行 Driver 自动入队（ADR-0034，M3 第三片）**：`MergeQueue({queueFile})` 原子持久化 queue/integrated/history，重启恢复 pending/队首冲突；`runParallel({mergeQueue,resolveMergeConflict})` 自动把 pass worker 的 output.branch/commit 入队并 drain，返回 mergeResults/mergePending。证据：`tests/merge-persistence.test.js` 3/3、`evals/suites/m3-merge-persistence.mjs` 3/3；总测试 117。未实现冲突任务/HITL 自动编排、多进程锁/幂等、容器后端、本地小模型、非 DSH adapter。
26. **CliWorkerAdapter 非 DSH CLI worker（ADR-0035，M3 第四片）**：spawn 外部 CLI，stdin+CAIRNLINE_INPUT 传输入；解析 JSON 信封/纯文本；非零退出可配 transient/permanent、超时 SIGKILL CLI_TIMEOUT、spawn 错误 permanent；可直接接入 MissionDriver。证据：`tests/cli-adapter.test.js` 4/4、`evals/suites/m3-cli-adapter.mjs` 4/4；总测试 121。未实现 ACP/HTTP/容器 adapter、能力/凭据透传、容器后端、本地小模型/多进程锁。
27. **容器后端能力探测 + 显式 blocked（ADR-0036，M3 第五片）**：`probeContainerRuntime` 探测 docker/podman `--version`，返回可用 runtime/version 或 blocked+CONTAINER_RUNTIME_UNAVAILABLE+checked+reason；`ContainerBackend.status/requireOrBlock` 缓存并抛结构化错误，拒绝静默 in-place 降级。证据：`tests/container-backend.test.js` 4/4、`evals/suites/m3-container-backend.mjs` 4/4；总测试 125。尚未实现自包含运行时/镜像随包交付、实际容器执行/隔离、容器 adapter/干净机器验收/plugin 调度阻塞；冲突任务/HITL、多进程锁、本地小模型仍待做。
28. **过期 worktree/分支清理 + MergeQueue 幂等入队（ADR-0037，M3 第六片）**：`pruneStale` 保留 activeIds/maxAgeMs 内项与主 checkout/integration，清理过期 worker worktree 与 cairnline/wt-* 分支；`enqueue` 同 id 幂等。证据：`tests/stale-worktree-cleanup.test.js` 3/3、`evals/suites/m3-stale-cleanup.mjs` 3/3；总测试 128。未实现多进程锁、容器运行时交付/执行、本地小模型、冲突任务/HITL、定期 prune。
29. **MergeQueue 跨进程单写者锁 + 锁内重载（ADR-0038，M3 第七片）**：`<queueFile>.lock` 原子 mkdir/owner pid/stale mtime/超时 QUEUE_LOCKED；enqueue 同步锁、processNext 异步锁；锁内 reload 后操作/save，finally 释放。证据：`tests/merge-lock.test.js` 4/4、`evals/suites/m3-merge-lock.mjs` 4/4；总测试 132。未实现通用任务板锁、租约心跳、容器运行时交付/执行、本地小模型、冲突任务/HITL。
30. **MissionSupervisor tick 集成周期 worktree 清理（ADR-0039，M3 第八片）**：tick recoverOrphans 后按 active attempt ids 保护并 pruneStale，返回 prunedWorktrees；未配置 manager 为 null。证据：`tests/supervisor-prune.test.js` 3/3、`evals/suites/m3-supervisor-prune.mjs` 3/3；总测试 135。未实现插件自动 timer/多实例锁、自包含容器运行时/执行/adapter、本地小模型/API、冲突任务/HITL。
31. **本地/外部模型路由基础（ADR-0040，M3 第九片）**：ModelRouter status 缓存可用性；auto local→external、显式 route 按 fallback(local/external/none)；成功返回 route/model/baseUrl/fallbackUsed/tried，全不可用抛 MODEL_UNAVAILABLE(blocked/tried/status)。证据：`tests/model-router.test.js` 3/3、`evals/suites/m3-model-router.mjs` 3/3；总测试 138。尚未实现实际本地模型推理/外部 API 请求/超时重试成本/HTTP 健康检查/凭据、自包含容器后端、冲突任务/HITL、插件 timer/多实例锁。
32. **HTTP 模型客户端（ADR-0041，M3 第十片）**：HttpModelAdapter 调 OpenAI 兼容 chat completions（可选 Bearer apiKey 不落日志），解析 content/usage/model，结构化 MODEL_HTTP_ERROR/MODEL_INVALID_RESPONSE/MODEL_TIMEOUT（AbortController），可注入 fetchImpl。证据：`tests/model-client.test.js` 4/4、`evals/suites/m3-model-client.mjs` 4/4；总测试 142。未实现本地小模型随包嵌入/运行时/流式工具调用/成本/健康检查/凭据存储、自包含容器后端、冲突任务/HITL、插件 timer/锁。
33. **MergeQueue 冲突升级/HITL 记录（ADR-0042，M3 第十一片）**：未解决冲突创建/复用持久化 escalations（id/itemId/ref/taskId/conflicts/status open/createdAt），随 status().escalations/escalationsList() 暴露；resolver 成功自动 resolved；resolveEscalation 人工标记 resolvedBy/note/resolvedAt。证据：`tests/merge-escalation.test.js` 3/3、`evals/suites/m3-merge-escalation.mjs` 3/3；总测试 145。未实现自动冲突任务/HITL UI/通知、自包含容器后端、本地小模型、插件 timer/多实例锁、任务板锁。
34. **冲突解决任务描述符 + escalation 通知回调（ADR-0043，M3 第十二片）**：onEscalation 新建 open escalation 通知一次（复用不重复、异常隔离）；conflictTaskFor 返回受限描述符（conflict-task:<id>/kind/goal/conflicts/ref/taskId/attemptId/maxAttempts2/allowedActions read,edit,test/escalationId），无 open 或解决后 null。证据：`tests/escalation-task.test.js` 2/2、`evals/suites/m3-escalation-task.mjs` 2/2；总测试 147。未自动提交 MissionRuntime/调度/HITL UI/审批；容器后端/本地小模型/插件 timer/任务板锁仍缺。
35. **冲突 escalation 物化为 draft Mission（ADR-0044，M3 第十三片）**：dispatchConflictTask 把 open escalation 描述符物化为独立 draft mission（createMission+acceptPlan 单 pending 任务），幂等，无 open 返回 null，不自动 arm/start。证据：`tests/conflict-task-dispatch.test.js` 2/2、`evals/suites/m3-conflict-task-dispatch.mjs` 2/2；总测试 149。未实现自动启动/调度、HITL UI/审批通知、resolver 回写 mission、容器后端/本地小模型/插件 timer/任务板锁。

---

*本文档为 M0 冻结版（Frozen v1.0），不含实现代码；§14 的 M1/M2 退出标准与 §19 为后续经 ADR-0010 及后续 ADR 校准的实施注记。M0 已完成：设计冻结、命名定案（Cairnline）、ADR-0001..0008、公开仓库与治理文档。M1 已按 ADR-0010 收口为 M1.1 usable（`0.1.1-alpha.0`，部分范围）；M2 已按声明范围收口为 `0.2.0-alpha.0`（ADR-0031，验收报告 docs/m2-acceptance.md）：G1–G4 按声明范围通过，Mission Runtime ADR-0016–0031 已实现，真实 DSH headless 宿主强杀恢复 smoke PASS 9/9、falseCompletionRate=0。*
