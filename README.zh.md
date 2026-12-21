# Cairnline

> [English](README.md) | 中文

**DeepSeek Harness（DSH）的持久任务运行时——以及更多。**

当前版本：`0.4.0-alpha.0`（M4 进行中）。M2 已于 `0.2.0-alpha.0` 收口；M3 已于 `0.3.0-beta` 收口。见 [docs/m2-acceptance.md](docs/m2-acceptance.md)、[docs/m3-acceptance.md](docs/m3-acceptance.md)、[docs/m4-gates.md](docs/m4-gates.md)。

[English README](README.md) · [快速开始](docs/QUICKSTART.zh.md) · [设计文档](docs/DESIGN.md) · [ADRs](docs/adr/README.md) · [路线图](ROADMAP.zh.md) · [实现细节](docs/DETAIL.zh.md)

---

## 为什么做 Cairnline

DSH 是干净、可扩展的 agent 内核：Cordis 插件树、事件溯源会话日志、带门禁的工具流水线，以及 sandbox、审批、模型和文件的可替换 capability seam。但它是回合级 harness：

- 目标、工作流、后台任务与 workspace diff 不能跨进程保存；
- 完成由模型自述，没有独立评估器，也没有预算账本；
- 上下文依赖有损摘要和启发式 token 估算；
- 并行 agent 共享文件系统，只有建议性的写范围，没有合并队列；
- 安全止步于文件写：网络、进程和凭据都不受治理；
- 没有轨迹级评测闭环把失败转成更好的技能或策略。

Cairnline 是 **Harness+ overlay**：用一组 DSH bundle/plugin 补齐缺失的任务层，不 fork、不 patch DSH 内核。

Cairnline 是独立社区项目，与 DeepSeek 无隶属或背书关系。DSH 采用 MIT 许可；见 [LICENSE](LICENSE)。

## Cairnline 提供什么

1. **Mission Runtime** — 持久、可恢复、带预算的长任务；完成由独立评估器和证据认证，而非模型自述。
2. **持久编排** — checkpointed workflow、带租约/fencing token 的任务板、每 worker 独立工作区、串行合并队列、冲突 mission 和 HITL dashboard/通知。
3. **容器隔离** — 自包含 QEMU microVM 后端（QEMU TCG + Alpine minirootfs，离线 runtime bundle，无需 Docker/WSL/管理员），默认容器隔离配置与显式 blocked 状态；同时提供 worktree/CLI worker。
4. **上下文与记忆** — CJK 感知 token 计量与校准、工具/技能渐进披露、结构化 compaction；MemoryService 内置 multilingual-e5-small INT8 ONNX 神经嵌入（384 维）、SQLite FTS5 混合召回、凭据拒绝、去重、主题冲突与无内容审计删除。
5. **策略与安全** — 声明式策略引擎、可按作用域撤销的授权、SSRF 守卫、评估器只读隔离、CLI 环境白名单、dataDir 单写者实例锁。
6. **模型与学习** — 本地 llama.cpp 模型运行时、ModelRouter 与 TieredModelRouter（strong/standard/cheap）预算感知降级、OpenAI-compatible HTTP 客户端、失败→提案流水线（人工评审，永不自动生效）、评测回归门禁与 memcore 只读桥。

### 设计原则

- **默认持久** — 先写状态再产生副作用；已确认事件跨崩溃保留。
- **先度量再放权** — 能力必须带有测试、评测和可复现证据。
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

## 安装

要求：DSH `0.3.x`（已在 `0.3.0-rc.2` 验证），Node `>=24.22.3`。

```powershell
git clone https://github.com/SpringEcho/cairnline.git
cd cairnline
npm ci
dsh plugin --profile web add .
```

`npm ci` 会安装 ONNX 嵌入运行时（`onnxruntime-node@1.31.1`）和 tokenizer（`@huggingface/tokenizers@0.2.0`）。

运行时资产单独安装到 Cairnline 的 runtime 目录：

```powershell
# QEMU microVM 容器运行时（QEMU 11.2 + Alpine 3.25 minirootfs，SHA-256 固定）
npm run provision:qemu-runtime
# 或从离线发行 zip 安装
node scripts/install-qemu-runtime.mjs --zip <cairnline-qemu-runtime.zip> --target "$env:DSH_HOME\cairnline\runtime\qemu-container"

# 内置本地神经嵌入模型（multilingual-e5-small MIT INT8 ONNX，384 维）
npm run provision:embedding-model

# 可选本地 llama.cpp 生成模型（TinyStories-260K）
npm run provision:local-model
```

默认 runtime 路径位于 `$DSH_HOME/cairnline/runtime/`（默认 `$DSH_HOME/cairnline/runtime`）。可通过 `mission.isolation.runtimeDir`、`memory.embedding.runtimeDir`、`mission.localModel.runtimeDir` 或 `CAIRNLINE_QEMU_RUNTIME_DIR` / `CAIRNLINE_EMBEDDING_MODEL_DIR` / `CAIRNLINE_LOCAL_MODEL_DIR` 覆盖。

QEMU runtime 缺失或 manifest 校验失败时，容器隔离返回显式 blocked 状态（`QEMU_RUNTIME_UNAVAILABLE` / `QEMU_BUNDLE_INVALID`），不会静默降级到 worktree。

配置默认值位于 [`src/config.js`](src/config.js)；在 profile patch 的 `cairnline` 行覆盖（见 [`docs/DETAIL.md`](docs/DETAIL.zh.md) 和 [`cordis.patch.yml`](cordis.patch.yml)）。

## 当前能力

### M1 / M2（已收口）

- 预算账本（会话总额 + aux 子上卷）、CJK 感知估算 + 自适应校准、人民币峰谷价目表、opt-in 硬上限。
- 工具/技能渐进披露、策略引擎 + 审批授权、SSRF 守卫。
- MissionRuntime（事件溯源 JSONL + SQLite 投影）、EffectLedger、MissionDriver、ArtifactStore + Handoff、DSH 适配器、workspace 校验/GC、插件 workflow 工具、角色预算、Supervisor tick、workflow action ACL、评估器工具隔离、artifact pin、结构化 compaction、只读 dashboard。
- 真实 DSH headless 宿主强杀恢复 smoke（确定性回环 provider）。

### M3 `0.3.0-beta`（已收口）

- 并行 DAG `MissionDriver.runParallel`：有界并发、依赖门控、epoch fencing。
- `WorktreeManager` + 持久 `MergeQueue`：跨进程锁/reload、冲突 escalation、冲突 mission 派发/驱动、HITL dashboard（token/Origin 保护 resolve）、JSONL/webhook 通知。
- `CliWorkerAdapter`（环境白名单、secret 过滤）、`ContainerWorkerAdapter`（镜像 digest、非 root、cap-drop、extraArgs allowlist）、`QemuContainerWorkerAdapter`、`QemuWorktreeWorkerAdapter`。
- QEMU microVM 容器后端：离线 bundle、发行 zip、worktree 快照/回传、4 worker 容器并行修复验收 PASS 8/8（冲突可解、主工作区不变）。
- 本地 llama.cpp 运行时 + TinyStories-260K GGUF、HTTP 模型客户端、冲突 mission 真实驱动、dataDir 单写者实例锁、重启续跑验收 PASS 10/10。
- 默认容器隔离配置（`mission.isolation.mode=container`）、离线 runtime 安装器、同机 clean-room 离线安装验收 PASS 6/6。

### M4 `0.4.0-alpha.0`（进行中）

- **MemoryService**：remember / recall / forget / consolidate / review / export / status；scope/kind/refs/source/confidence/importance/topic/TTL；凭据拒绝与无内容审计；精确/近邻去重；topic 冲突并存；global pending_review。
- **本地神经嵌入**：multilingual-e5-small（MIT，INT8 ONNX，384 维），onnxruntime-node；e5 query/passage 前缀；masked mean pooling + L2 normalize；真实 CPU smoke PASS 6/6（中文查询语义召回）。
- **SQLite FTS5**：WAL FTS5 记忆索引、事务式 sync、BM25 + scope 过滤、混合召回 `fts` 分量、重开持久化。
- **失败→提案**：`ProposalPipeline`、失败分类、draft 提案（eval-case/skill-draft/policy-rule/context-adjustment）带证据/版本；人工 accept/reject；`applied:false`；MissionDriver 自动捕获 worker/evaluator 失败。
- **评测回归门禁**：基线对比阈值、样本不足/无可比指标 fail-closed、CLI + CI baseline self-check、部分基线报告。
- **分层模型路由**：`TieredModelRouter` strong/standard/cheap、预算感知降级、显式硬上限阻断和 tried 记录。
- **memcore 桥**：只读 approved JSONL 导出 + 可选只读 CLI recall，不写 memcore。
- **工具**：`cairnline_memory`、`cairnline_proposals`（已纳入 own-tool 曝光体系）。
- **外部 provider**：真实 DeepSeek chat（`https://api.deepseek.com`，响应 model `deepseek-flash`）和阿里云百炼 `text-embedding-v3`（1024 维）smoke PASS 2/2。

M4 `1.0.0` 尚未发布。剩余范围：完整目标指标基线（外部 provider 成本/延迟/重试/人工干预、vanilla DSH vs Cairnline A/B）、审核 UI 与 accepted 提案 PR/eval/skill 自动化、sqlite-vec 持久向量、完整政策/兼容/安全公告文档与外部贡献者。

## 测试与验收

```powershell
npm run check        # 静态模块/清单/bundle 检查
npm test             # node --test
npm run eval         # 确定性 eval suite
npm run smoke:qemu-parallel-repair
npm run smoke:restart
npm run smoke:neural-embedding
```

验收报告位于 `evals/reports/`；M3/M4 状态与证据见 `docs/m3-acceptance.md`、`docs/m4-gates.md`、`docs/DETAIL.md`。

## 关键决策

| 主题 | 决策 | 记录 |
|---|---|---|
| 名称 | Cairnline（`cairn` 路标 + `line` 路线） | [ADR-0001](docs/adr/0001-adopt-design-and-name.md) |
| 本地存储 | JSONL 事件日志为真源 + SQLite 派生投影 | [ADR-0002](docs/adr/0002-local-storage.md) |
| 向量检索 | 内置离线多语言嵌入模型 + 外部适配器 | [ADR-0003](docs/adr/0003-embeddings.md)、[ADR-0073](docs/adr/0073-neural-local-embedding.md) |
| 隔离 | M3 起容器为必选；自包含 QEMU microVM runtime 通过离线 bundle/安装器交付 | [ADR-0004](docs/adr/0004-container-isolation.md)、[ADR-0056](docs/adr/0056-qemu-microvm-container-backend.md) |
| 评估器与预算 | 默认独立评估器；mission 预算内执行/评估子账户 | [ADR-0005](docs/adr/0005-evaluator-and-budget.md) |
| Worker | 通过 `WorkerAdapter` 一等支持非 DSH 后端（CLI、容器） | [ADR-0006](docs/adr/0006-heterogeneous-workers.md)、[ADR-0035](docs/adr/0035-cli-worker-adapter.md)、[ADR-0056](docs/adr/0056-qemu-microvm-container-backend.md) |
| 学习闭环 | 失败 → 分类提案 → 人工评审；绝不自动生效 | [ADR-0069](docs/adr/0069-failure-proposal-pipeline.md) |

## 路线图

| 里程碑 | 重点 | 状态 |
|---|---|---|
| **M0** | 设计冻结、命名、治理、公开仓库 | 完成 |
| **M1** `0.1.0-alpha` / `0.1.1-alpha.0` | 预算账本、估算/校准、渐进披露、授权、SSRF 守卫、确定性夹具 | 已收口（M1.1 usable，部分范围；ADR-0010） |
| **M2** `0.2.0-alpha.0` | Mission Runtime、评估器、崩溃恢复、结构化 compaction、真实 DSH headless 恢复 smoke | 已收口 — [docs/m2-acceptance.md](docs/m2-acceptance.md) |
| **M3** `0.3.0-beta` | 持久工作流、worktree、QEMU microVM 容器隔离、合并队列、冲突/HITL、本地模型、实例锁 | 已收口 — [docs/m3-acceptance.md](docs/m3-acceptance.md) |
| **M4** `1.0.0` | 记忆服务、神经嵌入 + FTS5、失败→提案、回归门禁、分层路由、memcore 桥、文档/治理 | 🚧 进行中（`0.4.0-alpha.0`）— [docs/m4-gates.md](docs/m4-gates.md) |

详见 [docs/DESIGN.md](docs/DESIGN.md)。

## 贡献

欢迎贡献。请阅读 [CONTRIBUTING.md](CONTRIBUTING.zh.md)、[GOVERNANCE.md](GOVERNANCE.zh.md) 和 [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.zh.md)。提交需 DCO 签署（`git commit -s`）。安全问题仅通过 [SECURITY.md](SECURITY.zh.md) 报告，不要公开 issue。

## 许可与致谢

Cairnline 采用 [MIT License](LICENSE)。

基于 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（`@deepseek-ai/dsh`），同为 MIT 许可，Copyright (c) 2026 DeepSeek。Cairnline 与 DeepSeek 无隶属或背书关系。
