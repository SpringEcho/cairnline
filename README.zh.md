# Cairnline

**面向 DeepSeek Harness（DSH）的持久任务运行时——并延伸到其它 agent 后端。**

> 状态：**M0——设计冻结。** 当前仓库只包含设计文档、治理文件与决策记录，尚无可安装代码；实现从 M1（`0.1.0-alpha`）开始。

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

## 路线图

| 里程碑 | 重点 | 状态 |
|---|---|---|
| **M0** | 设计冻结、命名、治理、公开仓库 | ✅ 完成（本提交） |
| **M1** `0.1.0-alpha` | 预算账本、精确计量、工具/技能渐进披露、审批记忆、SSRF 守卫、最小 eval harness | 下一步 |
| **M2** `0.2.0-alpha` | Mission Runtime、评估器、崩溃恢复、结构化 compaction | 计划中 |
| **M3** `0.3.0-beta` | 持久工作流、租约/围栏、worktree + **必选容器隔离**、合并队列、首批非 DSH worker 适配器 | 计划中 |
| **M4** `1.0.0` | 记忆服务、评估/学习闭环、模型路由、强化策略引擎 | 计划中 |

完整架构、数据模型、流程、威胁模型与退出标准见 [docs/DESIGN.md](docs/DESIGN.md)。

## 参与贡献

M1 开放代码库后欢迎贡献。请先读 [CONTRIBUTING.md](CONTRIBUTING.md)、[GOVERNANCE.md](GOVERNANCE.md)、[CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)。提交需 DCO 签署（`git commit -s`）。安全问题只走 [SECURITY.md](SECURITY.md) 的私下渠道，不要开公开 issue。

## 许可与致谢

Cairnline 以 [MIT License](LICENSE) 发布。

它构建于 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（`@deepseek-ai/dsh`，同为 MIT，Copyright (c) 2026 DeepSeek）。Cairnline 与 DeepSeek 无隶属关系，也不获其背书。
