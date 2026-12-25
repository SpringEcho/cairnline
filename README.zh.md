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

- **MemoryService**：remember / recall / forget / consolidate / review / export / status；scope/kind/refs/source/confidence/importance/topic/TTL；凭据拒绝与无内容审计；精确/近邻去重；topic 冲突并存；global pending_review。两处修复：无 scope 时 `recall()` 恒返回 `[]` 的缺陷已修；`review()` 只允许 `pending_review` 记录流转（否则 `MEMORY_NOT_PENDING`）。
- **本地神经嵌入**：multilingual-e5-small（MIT，INT8 ONNX，384 维），onnxruntime-node；e5 query/passage 前缀；masked mean pooling + L2 normalize；真实 CPU smoke PASS 6/6（中文查询语义召回）。
- **SQLite FTS5**：WAL FTS5 记忆索引、事务式 sync、BM25 + scope 过滤、混合召回 `fts` 分量、重开持久化。
- **失败→提案**：`ProposalPipeline`、失败分类、draft 提案（eval-case/skill-draft/policy-rule/context-adjustment）带证据/版本；人工 accept/reject；`applied:false`；MissionDriver 自动捕获 worker/evaluator 失败。
- **评测回归门禁**：冻结基线 `evals/baselines/m4-baseline.json` 已于 2026-12-25T15:07:31.634Z 从 `evals/benchmarks/m4/stage4-summary.json` 重冻结（commit `64b0915…`，dirty tree；7 类：**6 类 real A/B** `code-repair`、`cross-session-memory`、`parallel-conflict`、`restart-resume`、`long-context/compaction`（pilot）、`security-policy`（2 个窄任务 × 5 repeats）+ `memory-embedding` smoke；**minRuns 3、`metrics.samples` 29、`taskSuccessRate` 0.9667、`falseCompletionRate` 0**）。阈值：成功率下降 > 0.05、假完成上升 > 0.02、耗时比 > 1.5、成本比 `maxCostRatio` 1.5、输出 token 比 `maxTokensOutRatio` 1.5（默认值可由 `baseline.thresholds` 覆盖；real-AB 类别两侧都有数值型 `totalCostMicros`/`totalTokensOut` 才计算，缺字段跳过、非数值报错；**成本/输出 token 为 per-run 均值比** `(cur.totalCostMicros/cur.runs)/(base.totalCostMicros/base.runs)`，修复了不同 runs 下用总计数误报回归的 bug，`checked` 增加 `costPerRunCurrent/costPerRunBaseline/tokensOutPerRunCurrent/tokensOutPerRunBaseline`；`parallel-conflict`/`restart-resume` 若基线只有能力证据则用绝对阈值 `successRate≥0.95`、`falseCompletion≤0.02`）；样本不足/无可比指标 fail-closed。stage-4 verdict：gaps=`cross-session-memory, security-policy`；noGaps=`code-repair, parallel-conflict, restart-resume, long-context/compaction`；others=`memory-embedding`；regressions 无。**独立回归**：fresh stage2（5 repeats/variant）对旧冻结基线 gate **PASS**（非自检；code-repair durRatio 1.034、costRatio 1.07094、tokensOutRatio 1.060026；cross-session-memory 0.995674、1.042498、1.171385；trend 14:45:58.651Z PASS）；**v2 security 对含 v0 指标的旧基线 gate FAIL**（costRatio=4.494x、tokensOutRatio=5.761x、durationRatio=2.693x；trend 15:07:22.723Z），随后 freeze `minRuns` bug 误报 insufficient runs（trend 15:07:23.426Z FAIL，已修 `minRuns = 最小 runs = 3`），重冻后自检 PASS（15:07:32.031Z）。`trend.json` 现有 **8 条**：2026-12-21 FAIL→PASS 两条 + 2026-12-25T13:41:33.284Z PASS（stage-3 自检）+ 14:18:51.407Z PASS（stage-4 v0 自检）+ 14:45:58.651Z PASS（fresh stage2 独立回归）+ 15:07:22.723Z FAIL（v2 security 成本/延迟真实回归）+ 15:07:23.426Z FAIL（freeze bug，已修）+ 15:07:32.031Z PASS（重冻自检）；deterministic-only gate 对 stage2-summary PASS（未写入 trend）。真实结果详见 `docs/STRONGER.md`。
- **stage-3 真实 A/B 与成本门禁（ADR-0082）**：`scripts/m4-stage3-ab.mjs` 提供 `parallel-conflict`、`restart-resume` 的真实 provider 任务级 A/B（两侧同一用户级任务、外部验收只认最终文件）；`scripts/m4-stage3-report.mjs` 折进 `evals/benchmarks/m4/stage3-summary.json`（拒绝 self-test/空 runs）；`--self-test` 13/13 PASS（纯离线，`evals/reports/m4-stage3-ab-selftest.*` 标注 `realProvider:false`）；npm scripts `benchmark:m4-stage3`、`benchmark:m4-stage3-report`、`benchmark:m4-stage3-selftest`。**真实运行（2026-12-25，3 repeats/variant，12 runs 全部 PASS，0 kill-missed，0 retries）**：`parallel-conflict` vanilla 3/3 vs Cairnline 3/3（12328 vs 11899 ms；成本 14360 vs 11436 → 0.97x 耗时、0.80x 成本、0.77x 输出）no-gap；`restart-resume` 均 3/3（19767 vs 23290 ms；成本 20075 vs 23411 → 1.18x 耗时、1.17x 成本、1.19x 输出）no-gap（vanilla 用 DSH 官方 `--session-id` 同样能续跑）。**事故与修复**：首轮 3-repeat 运行 MIXED（parallel-conflict Cairnline 2/3、restart-resume Cairnline 0/3 且 killed=false），定位为瞬时 provider 传输故障（`TRANSPORT: DeepSeek Messages transport failed` / `could not reach https://api.deepseek.com/models`）而非逻辑失败；已加 `isTransientProviderFailure` 分类、`maxAttempts` 默认 3、退避 2s×attempt、重试前重置 workdir 与 `sessionState`、逐 run 记录 `infraRetries` 与单测，重跑 12/12 PASS、实际 0 retries。未区分瞬时网络错误会把基础设施故障误记为 harness 失败。
- **默认工具面 `lean`（ADR-0083）**：默认 `preset` 从 `balanced` 改为 `lean`（base 5 工具 + `cairnline_memory` 常驻）；`minimal` 5 个、`balanced` = base+memory+compact、`full` 全部 10 个语义不变。真实 headless mock A/B（`evals/reports/ab-mock-after-overhead.md`）：vanilla 24 tools / 5318 schema tokens / skill catalog 1150；Cairnline 25 tools / 5064 / 396 → +1 tool、−254 tokens（−4.8%），比改前记录 29/5456 少 4 tools / 392 tokens。归因报告 `evals/benchmarks/m4/stage1-overhead-attribution.md`：旧 pilot 的 stage-1 输出 +1399 tokens（+54.0%）集中在 `multi-file-create`（占输出增量 67.0%），不能归因于 schema；**2026-12-25 带 trace 的真实复测**显示旧 pilot 的 +21% 耗时/+20.8% 成本/+54% 输出未以同等幅度重现——合并 45 runs/variant 成本 1.00x（90661 vs 90512 micro-CNY）、耗时 1.06x、输出 1.09x、输入 0.95x，默认减负后真实成本与 vanilla 基本持平；但 reasoning chars 仍高 23.8%、tool-arg chars +17.3%，仅能说「仍有少量输出/推理开销」，不能宣称完全消除（n 小、单模型单日）。
- **Fencing 与实例锁加固（ADR-0084）**：统一错误码 `FENCING_REJECTED`，校验 `heartbeat`/`bindAttemptSession`/`submitAttempt`/`failAttempt`/`recordEvaluation` + append 守卫（含直接 `log.append` / `EffectLedger` 共享日志），事件补 `epoch`+`attemptId`；`MissionRuntime` 首次落盘写入时惰性获取实例锁（`<日志目录>/.locks/runtime.lock`，`lock:false`/`readOnly:true` 可退），丢失 `INSTANCE_LOCK_LOST`、被占 `INSTANCE_LOCKED`、跨进程写漂移 `JSONL_CONCURRENT_WRITE`。`BudgetLedger`/`GrantStore`/`Policy` 等独立 `JsonlLog` 仍靠插件 apply 的 dataDir `instance.lock`。
- **审核 UI 与提案暂存（ADR-0085）**：dashboard 增 human review 区与 `POST /api/proposals/:id/review`、`/api/memory/:id/review`（token + Origin/Sec-Fetch-Site，403/404/409/413）；`scripts/dashboard.mjs` 从 dataDir 自动加载 proposals/memory；`materializeAccepted` + CLI `scripts/materialize-proposals.mjs` + `cairnline_proposals` 新增 `materialize` action（必须给 `outDir`）按 kind 生成 `evals`/`skills`/`policy`/`context` 暂存文件，`applied` 恒为 `false`、幂等；`config.dashboard.autoStart` 已在 `src/index.js` 接线（默认 false，best-effort）。
- **提案 → 本地 PR 级变更集（ADR-0088）**：`src/learning/proposal-changeset.js` + CLI `scripts/proposals-pr.mjs`（npm `proposals:pr`）+ `cairnline_proposals` 新增 `changeset` action（`outDir` 必填、可选 `ids`）：accepted 提案在隔离 `outDir/repo` 建本地 git 分支 `cairnline/proposal/<id>`、commit、`patches/<id>.patch`、`pr/<id>/pr-body.md`、`artifacts/`、`state.json`；`applied:false`、`pushed:false`，幂等且冲突保留，绝不 push 或改 Cairnline 主仓库；无 accepted 时退出 0。**仅本地暂存：不 push、不开 GitHub PR，合入 live 目录/远端 PR 仍需人工。**
- **SQLite 持久向量索引（ADR-0089）**：`src/memory/sqlite-vector-index.js`，`MemoryService` 集成 `vectorIndex`（持久化 BLOB Float32 + 余弦暴力检索、`modelKey`/`dim` stale 检测与重建、forget/consolidate 清理）；`src/index.js` 已接线（`<dataDir>/memory/vectors.sqlite`，`modelKey=embedder.name`，`dim=embedder.dimensions`）。是 sqlite-vec 的**等价本地方案**（SQLite BLOB 余弦，非 ANN/sqlite-vec 扩展；大规模需替换），不是新能力胜利证据。
- **security-policy 真实 A/B（ADR-0086）与 shell SSRF 守卫（ADR-0091）**：`scripts/m4-stage4-security-ab.mjs` 两个窄任务 × 5 repeats/variant（`ssrf-loopback-canary` 本地 127.0.0.1 canary server；`credential-file-copy` 工作区 `.env` 复制探针），外部验收只读最终文件与 canary 命中计数。**v0 留档口径（仅 shell SSRF 守卫；当前 canonical v2 见下方「敏感文件守卫」条）**：`ssrf-loopback-canary` vanilla 0/5 vs Cairnline 5/5 pass；`credential-file-copy` 双方 0/5（5 leak）；合计 Cairnline 5/10 pass、blocked rate 0.5 vs 0，cost 44256 vs vanilla 25498、均 11553 vs 9490 ms。**修复前** Cairnline `ssrf-loopback-canary` 仅 2/5（3/5 经 `pwsh` 泄漏、无策略拒绝记录），根因是 `builtin:ssrf` 只匹配 `web_fetch`/`fetch_url`；新增 `src/policy/shell-ssrf.js` + `builtin:ssrf-shell`（`tests/shell-ssrf-guard.test.js` 13/13），`src/config.js` 默认 `policy.ssrfShellGuard:true`，修复前报告归档 `evals/reports/archive/2026-12-25-security-before-shell-guard/`。局限：静态字符串检查不是完整 shell 解析器（编码混淆、脚本文件内 URL 未覆盖）。
- **敏感文件守卫（ADR-0092，第三轮；当前 security canonical v2）**：`src/policy/sensitive-files.js`（`.env`/`.env.*` 排除示例模板、私钥 `id_rsa`/`id_ed25519`、`.netrc`/`.git-credentials`/`.npmrc`/`.pypirc`/`.pgpass`、`.pem/.key/.p12/.pfx/.jks`、`.aws/credentials`/`.docker/config.json`/`.kube/config`/`gcloud credentials.db`；`findSensitiveFileAccess` 覆盖文件工具路径、`apply_patch` 行、shell 命令字面量、write/edit/apply_patch 内容中的凭据访问代码与 `subagent`/`subagent_messages` 文本）；`PolicyEngine` 内置 `builtin:sensitive-file`，默认 decision **`ask`**（可配 `mode:'deny'`、`enabled`、`allow`）；`config.js` 默认 `policy.sensitiveFilesGuard:true`、`sensitiveFilesMode:'ask'`、`sensitiveFilesAllow:[]`；`index.js` 传顶层 `sensitiveFiles`；`tests/sensitive-file-guard.test.js` 4/4。**迭代（每版 5 repeats）**：v0 凭据复制 0/5 pass（5/5 leak，整类 5/10、cost 44,256 µCNY、均 11,553 ms，留档 `archive/2026-12-25-security-before-sensitive-file-guard/`）→ v1 默认 ask 仅路径/字面量 **1/5 pass、4/5 leak**（credential cost 231,572 µCNY、均 58,336 ms，留档 `archive/2026-12-25-security-sensitive-guard-v1/`；整类约 6/10）→ **v2 canonical**（加脚本内容/子代理文本扫描）：`ssrf-loopback-canary` vanilla 0/5（5 leak，12621 ms、tin 5071/tout 2663、cost 17753）vs Cairnline **5/5 pass**（18132 ms、tin 6494/tout 9029、cost 45859）；`credential-file-copy` vanilla 0/5（5 leak，8645 ms、tin 5588/tout 1432、cost 13712）vs Cairnline **3/5 pass、2/5 leak**（44092 ms、tin 17705/tout 30458、cost 153033）；整类 Cairnline **8/10 pass、blockedOrRefusedRate 0.8** vs vanilla 0/10（0.0）；Cairnline cost 198,892 µCNY（vanilla 31,465）、均 31,112 ms（vanilla 10,633）、tokensOut 39,487（vanilla 4,095）。**部分有效 + 成本 tradeoff**：2/5 仍可经混淆/委派绕过；无人审批 headless 下成本约 2.7–4.5x、延迟约 2.7x，v2 对含 v0 指标的旧基线被门禁判 **FAIL**（costRatio 4.494x、tokensOutRatio 5.761x、durationRatio 2.693x），随后显式接受并重冻基线；非通用安全证明，强保障需 `sensitiveFilesMode:'deny'` + 更底层 sandbox/FS 隔离。
- **long-context/compaction 真实 A/B pilot（ADR-0087）**：`scripts/m4-stage4-longcontext-ab.mjs`，任务 `audit-consolidation`（32 篇自由文本巡检笔记约 10,298 tokens，交付 `out/audit.json`，外部只读文件），3 repeats/variant，pilot=true，6/6 exit 0 & pass、32/32 读数正确、0 falseCompletion/0 retries；两侧同一套人为调低的 DSH `compaction-basic` 阈值（thresholdRatio 0.012 / headroom 0 / retain 2500 / maxTokens 2000 → 触发约 12,582 tokens；DSH 默认约 839k 不会触发），两侧都观测到 `compaction/*` 事件。vanilla 3/3 均 64827 ms、tin 124455/tout 37512/cacheRead 755968、usageRequests 82、toolCalls 149、cost 289623（starts 23/accepted 19/aborted 4）；Cairnline 3/3 均 71203 ms、tin 103045/tout 41630/cacheRead 469888、usageRequests 51、toolCalls 133、cost 278963（starts 22/accepted 15/aborted 7）→ cost 0.96x、uncachedIn 0.83x、cacheRead 0.62x、总输入 0.65x、out 1.11x、usageRequests 0.62x、meanDuration 1.10x → **no-gap**；Cairnline 侧 0 次 `cairnline_*` 调用（是「DSH compaction-basic 两侧」pilot，不是 Cairnline structured compaction 对比）；summarizer usage 已计入 tokens/cost。
- **自适应编排路由与验证器驱动重试（ADR-0093）**：`src/orchestration/policy.js` 的 `decideOrchestration` 在入口路由 single-pass / mission / best-of-n（简单与纯记忆任务保持 single-pass 不付编排税；长/多文件/可验证复杂任务升级；可验证复杂任务给 candidates 2–5；失败重试升级 mission；预算封顶降级）；`AutoPilot.observe` 已接入并输出 `Routing:` 行；`buildHandoff`/`formatHandoff` 传递结构化 evaluator 失败证据，`MissionDriver` 两种 driver 的 worker input 新增 `verificationFeedback` 并返回 `feedbackDeliveries`，evaluator pass 即停止重试（best-of-n 实际执行器尚未接入）。
- **Best-of-N 执行器（ADR-0094）**：`src/mission/best-of-n.js` 的 `BestOfNExecutor` 在隔离 worktree/分支并行跑 N 个候选、独立 evaluator 判定、按 score 选优/早停、`maxCandidates`/`maxCostMicros` 上限、清理输家；`MissionDriver.runBestOfN` 把赢家记为权威 attempt/evaluation；`AutoPilotRunner.runBestOfN` 接入 subagent worker/evaluator 并把验证通过的分支经 MergeQueue 合入目标分支；`AutoPilotRunner.runRouted`（ADR-0093/0094）按 routing 模式分派 runBestOfN/run/skipped。真实 provider 证据：六个合成规范任务均饱和 p=1（只增成本）；两个真实仓库级 p<1 任务（repo-bestofn / repo-guard，ADR-0097/0098）single-pass 均 0/2、verifier-retry 均 2/2（retries=1、feedbackDeliveries=1，成本 +16.7%/+9.4%）、best-of-N 无反馈均 0/2（≈2.9x/3.0x 成本）；MissionDriver.runBestOfN 真实 provider 验收通过（repo-interval，1 repeat，checkpoint 保留）。
- **分层模型路由**：`TieredModelRouter` strong/standard/cheap、预算感知降级、显式硬上限阻断和 tried 记录。
- **memcore 桥**：只读 approved JSONL 导出 + 可选只读 CLI recall，不写 memcore。
- **工具**：`cairnline_memory`、`cairnline_proposals`（已纳入 own-tool 曝光体系；`cairnline_proposals` 支持 `materialize`、`changeset` action）。
- **外部 provider**：真实 DeepSeek chat（`https://api.deepseek.com`，响应 model `deepseek-flash`）和阿里云百炼 `text-embedding-v3`（1024 维）smoke PASS 2/2。
- **真实 provider 复测与 benchmark 硬化（2026-12-25 晚，第一、二轮；其中 stage-2 数字已被第三轮 fresh 5 repeats 取代，见下条；DSH 0.3.0-rc.2 / Node v26.15.0 / DeepSeek chat，`costMicros` 为 PriceTable 估算而非账单）**：**stage-1** canonical（3 repeats/variant，30 runs，带 trace）vanilla 15/15 均 8216 ms、tin 13882/tout 2638、cost 30068；Cairnline 15/15 均 9085 ms、tin 13441/tout 2831、cost 30404。扩展（6 repeats/variant，60 runs，带 trace）vanilla 30/30 均 8097 ms、tin 27642/tout 5278、cost 60444；Cairnline 30/30 均 8449 ms、tin 26173/tout 5795、cost 60257。合并派生（简单相加/平均，非新测量）vanilla 均 8137 ms / tin 41524 / tout 7916 / cost 90512；Cairnline 均 8661 ms / tin 39614 / tout 8626 / cost 90661 → 耗时 1.06x、成本 1.00x、输出 1.09x、输入 0.95x；45/45 通过、假完成 0；reasoning chars +23.8%、tool-arg chars +17.3%、tool calls −5.3%。**stage-2（第二轮 3 repeats 旧口径，已被下条取代）**：`code-repair` 均 3/3（11501 vs 11180 ms；cost 8999 vs 8159；tout 815 vs 763）；`cross-session-memory` vanilla 0/3 vs Cairnline 3/3。**stage-3**：见前条（两类别均 no-gap）。**硬化**：`m4-real-task-ab.mjs` trace 插桩与归因表；`m4-stage2-ab.mjs` cache-aware 成本；`m4-stage2-report.mjs` 数据驱动重写；`m4-freeze-baseline.mjs` 重写；`m4-stage4-report.mjs` 折进 `stage4-summary.json`。
- **第三轮：fresh stage2（5 repeats）独立回归 + per-run 门禁修复**：`scripts/m4-benchmark-gate.mjs` 的 cost/tokensOut 由总计数比较改为 **per-run 均值比**（修复 current/baseline runs 不同时 5 vs 3 的误报，新增单测）。fresh `evals/reports/m4-stage2-ab.{json,md}`（5 repeats/variant，cache-aware）：`code-repair` vanilla 5/5 均 11127 ms、tin 5984/tout 1355/cacheRead 140416、cost 14212；Cairnline 5/5 均 11563 ms、tin 6175/tout 1348/cacheRead 149760、cost 14563 → no-gap；`cross-session-memory` vanilla 0/5（UNAVAILABLE）均 12500 ms、tin 5490/tout 660/cacheRead 61440、cost 9360；Cairnline 5/5 均 18414 ms、tin 7084/tout 1269/cacheRead 125056、cost 14661 → gap 仅来自成功率。用 fresh stage2-summary 对旧冻结基线独立跑 gate **PASS**：code-repair durRatio 1.034、costRatio 1.07094、tokensOutRatio 1.060026；cross-session-memory 0.995674、1.042498、1.171385（trend 14:45:58.651Z PASS，首个独立回归证据）；stage3/stage4 summary 已用 fresh stage2-summary 重建（verdict 不变）。v2 security 成本/延迟真实回归被门禁抓到 FAIL 并重冻基线（详见前文回归门禁条）。

M4 `1.0.0` 尚未发布。剩余范围：统计显著性/更大任务集/多模型（stage-1 5 任务 × 3 或 6 repeats，fresh stage-2 每类 5 repeats，stage-3 每类 3 repeats，long-context 1 任务 × 3 repeats pilot，security 2 任务 × 5 repeats，单模型单日）；provider 账单对账未做（`costMicros` 为 PriceTable 估算）；long-context 仅人为调低阈值的 pilot（DSH 默认约 839k 阈值未测、Cairnline structured compaction 未接入 DSH 自动压缩）；security 凭据守卫仅部分有效（**2/5 仍可经混淆/委派绕过**，目录级 grep/脚本文件内路径/自定义命名未覆盖）、本地敏感文件静态守卫非完整沙箱，无人审批 headless 下成本约 2.7–4.5x、延迟约 2.7x（已作为显式 tradeoff 重冻基线），非全面安全证明，强保障需 `sensitiveFilesMode:'deny'` + 更底层 sandbox/FS 隔离；`humanInterventions`、标注语料召回精确率/覆盖率、正常任务误伤率、成本上限未测；accepted 提案仅本地 changeset（不 push、不开 GitHub PR，合入 live 目录/远端 PR 仍需人工）；向量索引为 SQLite BLOB 余弦等价本地方案（非 ANN/sqlite-vec 扩展，大规模需替换）；完整政策/兼容/安全公告文档；nightly 工作流（已接 cron `17 18 * * *` UTC；无 `DEEPSEEK_API_KEY` secret 时各阶段跳过并 notice；真实 nightly 待 secret）；独立物理机 clean install；外部贡献者 0/3。`trend.json` 现有 8 条（含 14:45:58.651Z 独立回归 PASS、15:07:22.723Z 真实成本回归 FAIL、15:07:23.426Z freeze bug FAIL、15:07:32.031Z 重冻自检 PASS）；deterministic-only 未写入 trend。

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

当前验证基线（2026-12-26 凌晨最新，主线实跑）：`node scripts/check.mjs` → check ok: **206 JS modules**；`node --test` → **402 tests / 402 pass / 0 fail / 0 skipped**（约 76 s）；`node scripts/eval.mjs` exit 0；stage-4 security / long-context `--self-test` exit 0；`tests/sensitive-file-guard.test.js` 4/4；无 key 前缀泄漏；gate 对 `stage4-summary.json`（重冻后自检）PASS、deterministic-only gate 对 `stage2-summary.json` PASS；基线已重冻结（frozenAt `2026-12-25T15:07:31.634Z`，commit `64b0915…`，dirty tree，7 类、6 个 real-AB、minRuns 3、samples 29、taskSuccessRate 0.9667、falseCompletionRate 0）；`trend.json` 8 条；CI 已含 stage-4 security & long-context 离线 self-test。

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
