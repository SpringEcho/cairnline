# Cairnline

> [English](README.md) | 中文

**让 coding agent 的长任务可恢复、可验证、可审计。**

Cairnline 是 DeepSeek Harness（DSH）的 **Harness+ 插件层**：不 fork DSH，为它补上持久 mission、预算账本、隔离执行、独立验证，以及「验证失败 → 带证据重试」的闭环。

`v0.4.0-alpha.0` · MIT · 410 tests · 206 JS modules

[快速开始](docs/QUICKSTART.zh.md) · [真实 A/B 证据](docs/STRONGER.md) · [设计文档](docs/DESIGN.md) · [Roadmap](ROADMAP.zh.md)

---

## 一句话看懂

普通 coding agent 是回合级的：回合结束就忘、完成靠模型自述、失败后从零重来。Cairnline 把任务变成持久 mission：

- **任务不丢**：目标、工作流、尝试与 checkpoint 先落盘；进程崩溃/重启后可恢复。
- **完成有证据**：独立 evaluator 判定 pass/fail；没有真实测试/命令/diff/hash 证据不算通过。
- **失败会修复**：evaluator 的失败证据回灌给 worker，进入下一轮定向重试。
- **并行但不打架**：每次尝试/每个候选有独立 worktree 与分支；赢家经串行合并队列合入目标分支。
- **预算有上限**：mission 与评估子账户都有账本；超出预算降级或停止。

## 真实结果（早期证据，不是营销数字）

两个真实仓库级 p<1 任务，同预算三臂 A/B（DeepSeek chat，2 repeats/arm）：

| 任务 | single-pass | verifier-retry | 无反馈 best-of-N |
|---|---:|---:|---:|
| `repo-bestofn`（实现 BestOfNExecutor，隐藏 `tests/best-of-n.test.js`） | 0/2 | **2/2**（成本 +16.7%） | 0/2（约 2.9x 成本） |
| `repo-guard`（实现敏感文件守卫，隐藏 11 个真实守卫测试） | 0/2 | **2/2**（成本 +9.4%） | 0/2（约 3.0x 成本） |

**怎么解读：**

- 当前被证明有效的增益来自 **verifier-retry（验证反馈闭环）**：两个任务都从 0/2 变成 2/2，只多一次调用。
- **无反馈 best-of-N 没有证明价值**：它只是多采样几份，成本更高；六个合成规范任务上三臂全部 p=1，编排只增加成本。
- 这是早期证据：2 个任务 × 2 repeats/arm、单模型单日，任务来自 Cairnline 自己的仓库快照，**无统计显著性**。不是「全面超越其他 harness」的证明。

完整数字、口径与负结果见 [docs/STRONGER.md](docs/STRONGER.md)；原始报告在 `evals/reports/`，基线在 `evals/baselines/`。

## Cairnline 能做什么

| 能力 | 你能得到什么 | 关键机制 |
|---|---|---|
| **持久任务与编排** | 长任务跨进程/崩溃可恢复；失败自动进入下一轮 | MissionRuntime 事件溯源、checkpoint/handoff、DAG 并发、fencing/租约、`verifier-retry`、`BestOfNExecutor`、自适应路由（single-pass / mission / best-of-n） |
| **隔离执行** | 并行 agent/候选不互相踩文件；隔离失败不会静默降级 | 每任务/候选独立 worktree + 分支、持久 `MergeQueue`、worktree/CLI/QEMU microVM worker |
| **可审计的完成** | done 不是模型自述，而是 evaluator + 证据 | 独立 evaluator、评估器只读隔离、证据 hash/测试输出、预算账本、失败→提案 |
| **上下文与记忆** | 跨会话记住项目事实；失败沉淀为可评审提案 | MemoryService、multilingual-e5-small 384 维 ONNX 嵌入、SQLite FTS5、持久向量索引、memcore 只读桥 |
| **策略与安全** | 凭据/网络/工具动作默认受控；有审计记录 | 声明式 policy、默认 `ask`/可选 `deny`、approval grant、敏感文件守卫、shell SSRF 守卫 |
| **模型与工具** | 可换模型/本地模型/受限预算；工具面默认精简 | `lean` 默认工具面、`ModelRouter`/`TieredModelRouter`、本地 llama.cpp、OpenAI-compatible、DeepSeek/百炼 external provider smoke |

## 快速开始

要求：DSH `0.3.x`（已在 `0.3.0-rc.2` 验证），Node `>=24.22.3`。

```powershell
git clone https://github.com/SpringEcho/cairnline.git
cd cairnline
npm run onboard
```

`npm run onboard` 自动完成依赖安装、DSH/profile 接入、运行时资产 provisioning（QEMU microVM runtime、multilingual-e5-small 嵌入模型、可选本地模型）并运行 `doctor`。缺少 QEMU runtime 时，容器隔离会返回显式 `blocked`，不会悄悄退回共享 worktree。

离线安装、部分 provisioning、健康检查与首次使用示例见 **[快速开始](docs/QUICKSTART.zh.md)**。

没有 API key 也可以先跑确定性验证：

```powershell
npm run check
npm test
npm run eval
```

## 适合谁 / 不适合谁

**适合：**

- 用 DSH 跑多步 coding / 工程任务，希望任务不丢、失败能带证据重试的人。
- 需要隔离候选、串行合入、预算上限、审计记录与人工审核门的人或团队。
- Windows 上不想装 Docker/WSL、需要免管理员权限隔离执行环境的人（QEMU microVM 后端）。

**暂不适合：**

- 一问一答、改一两行的轻量任务——直接走 single-pass 更便宜。
- 期待 1.0 稳定 API / 大规模生产 SLA 的用户——当前是 `0.4.0-alpha.0`，M4 进行中。
- 把策略守卫当内核级沙箱/安全证明的人——它是启发式纵深防御，强隔离需要容器/虚拟机和 `deny` 策略。

## 当前状态与边界

- **版本**：`0.4.0-alpha.0`。M1/M2/M3（`0.3.0-beta`）已收口；M4（`1.0.0`）进行中。
- **验证快照**：`node --test` **410/410 pass**；`check.mjs` **206 JS modules**；`eval.mjs` exit 0；stage5 `--self-test` **6/6**；CI windows-latest + ubuntu-latest 双绿。
- **安全守卫**：55 条守卫用例（shell SSRF 12 + 敏感文件 4 + hardening 39）。默认 `ask`，可配 `deny`；策略与边界见 [docs/policy.zh.md](docs/policy.zh.md)。
- **nightly**：`.github/workflows/m4-benchmark.yml` 已接 `workflow_dispatch` + cron `17 18 * * *` UTC；未配置 `DEEPSEEK_API_KEY` secret 时各阶段优雅跳过并保持绿色，真实 nightly 结果待配置 secret。
- **M4/1.0 仍未满足的退出条件**：外部贡献者合入 **0/3**；独立物理机 clean install 未验证；真实 nightly 需 secret；统计显著性、更大任务集、多模型、账单对账等仍开放。
- **安全声明**：启发式守卫会继续遇到新绕过面，且尚未经过独立第三方审计；不要把默认 `ask` 当加密或完整 DLP。

完整状态与逐项证据见 [docs/m4-gates.md](docs/m4-gates.md) 与 [docs/STRONGER.md](docs/STRONGER.md)。

## 设计原则

- **默认持久** — 先写状态再产生副作用；已确认事件跨崩溃保留。
- **先度量再放权** — 能力必须带测试、评测与可复现证据。
- **策略优于提示词** — 可执行规则属于策略引擎，不应膨胀系统提示词。
- **完成靠证据** — done 意味着已验证。
- **替换提供商，不 fork** — 通过 DSH seam 以下游 bundle 扩展。
- **上下文经济** — 按需检索与加载；常驻上下文是预算。

## 系统形态

```
L2  Experience     Dashboard · CLI · tools
L1  Cairnline      Mission Runtime · Orchestrator · Memory · Learning
  (DSH plugins)    Policy & Security · Eval · Model routing
L0  DSH kernel     Cordis · Session log · AgentLoop · Tools pipeline
  (unchanged)      ctx.llm ctx.tools ctx.fs ctx.shell ctx.sandbox ctx.approval
                   ctx.goals ctx.subagents ctx.jobs ctx.compaction ctx.tokenMeter …
```

## 文档地图

| 想了解 | 读这个 |
|---|---|
| 安装/首次使用 | [docs/QUICKSTART.zh.md](docs/QUICKSTART.zh.md) |
| 真实 A/B、负结果、范围边界 | [docs/STRONGER.md](docs/STRONGER.md) |
| M4 门禁与未完成项 | [docs/m4-gates.md](docs/m4-gates.md) |
| 策略、审批与安全边界 | [docs/policy.zh.md](docs/policy.zh.md)、[SECURITY.zh.md](SECURITY.zh.md) |
| 设计与实现 | [docs/DESIGN.md](docs/DESIGN.md)、[docs/DETAIL.zh.md](docs/DETAIL.zh.md) |
| 架构决策记录 | [docs/adr/README.md](docs/adr/README.md) |
| 路线图与验收 | [ROADMAP.zh.md](ROADMAP.zh.md)、[M3 验收](docs/m3-acceptance.md) |
| 贡献与治理 | [CONTRIBUTING.zh.md](CONTRIBUTING.zh.md)、[GOVERNANCE.zh.md](GOVERNANCE.zh.md) |

## 关键决策

| 主题 | 决策 | 记录 |
|---|---|---|
| 名称 | Cairnline（`cairn` 路标 + `line` 路线） | [ADR-0001](docs/adr/0001-adopt-design-and-name.md) |
| 本地存储 | JSONL 事件日志为真源 + SQLite 派生投影 | [ADR-0002](docs/adr/0002-local-storage.md) |
| 向量检索 | 内置离线多语言嵌入模型 + 外部适配器 | [ADR-0003](docs/adr/0003-embeddings.md)、[ADR-0073](docs/adr/0073-neural-local-embedding.md) |
| 隔离 | 默认容器隔离；自包含 QEMU microVM runtime 通过离线 bundle 交付 | [ADR-0004](docs/adr/0004-container-isolation.md)、[ADR-0056](docs/adr/0056-qemu-microvm-container-backend.md) |
| 评估器与预算 | 默认独立评估器；mission 预算内执行/评估子账户 | [ADR-0005](docs/adr/0005-evaluator-and-budget.md) |
| 学习闭环 | 失败 → 分类提案 → 人工评审；绝不自动生效 | [ADR-0069](docs/adr/0069-failure-proposal-pipeline.md) |

## 贡献

欢迎贡献。请阅读 [CONTRIBUTING.zh.md](CONTRIBUTING.zh.md)、[GOVERNANCE.zh.md](GOVERNANCE.zh.md) 和 [CODE_OF_CONDUCT.zh.md](CODE_OF_CONDUCT.zh.md)。提交需 DCO 签署（`git commit -s`）。安全问题仅通过 [SECURITY.zh.md](SECURITY.zh.md) 报告，不要公开 issue。

## 许可与致谢

Cairnline 采用 [MIT License](LICENSE)。

基于 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（`@deepseek-ai/dsh`），同为 MIT 许可，Copyright (c) 2026 DeepSeek。Cairnline 是独立社区项目，与 DeepSeek 无隶属或背书关系。
