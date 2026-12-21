# M4 进度与验收（1.0.0 目标）

- 开始日期：2026-12-20；开发版本：`0.4.0-alpha.0`（M4 `1.0.0` 退出标准远未满足）。
- M3 状态：`0.3.0-beta`，条件收口；第二台物理干净机器/真实第三方 provider 凭据为外部暂缓项，见 `docs/m3-acceptance.md`。

## DESIGN §14 M4 关键交付

Memory seam 与本地实现 + memcore 桥、评测回归门禁、失败→提案流水线、模型分层路由与降级、完整政策页面与文档。

退出标准：全部目标指标有基线对比；文档、贡献指南、兼容矩阵、安全公告流程就绪；至少 3 个外部贡献者合入。

## 已完成切片

### 第一片：Memory Service seam + 本地混合召回 + 敏感拒绝/审计（ADR-0068）

- `src/memory/embeddings.js`：`LocalHashEmbedding`（离线多语言 char/word n-gram 哈希向量）、`ExternalEmbeddingAdapter`（OpenAI-compatible `/embeddings` HTTP，Bearer/超时/结构化错误）、`createEmbeddingService`。
- `src/memory/memory-service.js`：`MemoryService` remember/recall/forget/consolidate/review/export/status；scope/kind/refs/source/confidence/importance/topic/TTL；secret 扫描拒绝 + 审计无内容；精确/近邻去重；topic 冲突并存并 conflictsWith；global pending_review；混合召回（vector+lexical+importance+recency）与预算截断；持久化 records.json + audit.jsonl；forget/consolidate 审计不含内容。
- 插件 apply：`ctx.cairnlineMemory`；config `memory` defaults。
- 证据：`tests/memory-service.test.js` 4/4。

### 第二片：失败→提案流水线（ADR-0069）

- `src/learning/proposals.js`：`ProposalPipeline` + `classifyFailure` + `proposalKindFor`；失败归类 → draft proposal（eval-case/skill-draft/policy-rule/context-adjustment），含证据与目标版本；`pending_review` → 人工 `review(accept/reject)`；accepted 仍 `applied:false`，不自动改策略/技能；持久化 `<dataDir>/learning/proposals.json`。
- 插件 apply：`ctx.cairnlineProposals`。
- 证据：`tests/proposal-pipeline.test.js` 3/3。

## M4 仍待完成

- Memory：默认本地**神经嵌入模型**（当前 LocalHashEmbedding 是离线哈希向量，非量化神经模型；DESIGN 要求默认自带本地小型嵌入模型）；SQLite FTS5 + sqlite-vec 混合存储；memcore 桥（只读导出/查询）；记忆维护 UI/工具注册；自动失败抽取。
- Eval：评测回归门禁（阈值/基线对比自动化）；真实 vanilla DSH vs Cairnline A/B 基线；失败→proposal 自动从 failed mission/attempt hook 收集。
- Learning：审核 UI、accepted proposal → PR/eval suite/skill 版本化合入；重新评测闭环。
- Model：模型分层路由与降级（tier selection、budget-aware degradation、健康检查/回退策略）；真实外部 provider 调用。
- Policy/文档：完整政策页面、贡献指南/兼容矩阵/安全公告流程就绪；至少 3 个外部贡献者合入。
- 全部目标指标基线对比（G1–G8 / M4 指标）。

### 第三片：评测回归门禁（ADR-0070）

- `src/eval/regression-gate.js`：`evaluateRegressionGate({baseline,current,thresholds,minSamples})` / `assertRegressionGate`；成功率/恢复率绝对下降阈值，假完成绝对上升阈值，成本/工具错误/重试/延迟/token/人工干预相对比例阈值，securityLeaks 绝对 0 容忍；缺失指标 skipped、无可比指标或样本不足 fail-closed；失败抛 EVAL_REGRESSION_GATE_FAILED。
- 证据：`tests/regression-gate.test.js` 3/3。
- 尚未接入真实 CI workflow/eval 自动报告；尚未有完整 vanilla DSH vs Cairnline baseline 报告。

### 第四片：模型分层路由与预算感知降级（ADR-0071）

- `src/mission/model-tiers.js`：TieredModelRouter（strong/standard/cheap）；请求档不可用或 budget.pressure>=threshold 时向便宜档降级并记录 tried；allowDegradation:false 抛 MODEL_DEGRADATION_REQUIRED；budget.hardExceeded 抛 MODEL_BUDGET_BLOCKED；全不可用 MODEL_UNAVAILABLE。
- 证据：`tests/model-tiers.test.js` 3/3。尚未接入真实 llm 执行/ledger 自动传 budget。

### 第五片：memcore 只读导出桥 + MissionDriver 自动失败捕获（ADR-0072）

- `src/memory/memcore-bridge.js`：MemcoreBridge.exportReadOnly 只读 JSONL 导出（approved 默认、pending 排除、二次敏感扫描、不写 memcore DB）；测试 memory-service 5/5。
- `src/mission/driver.js`：MissionDriver({proposalPipeline}) 自动捕获 worker/evaluator error 与 verdict fail 为 pending_review 提案（applied=false，evidence/targetVersion/taskGoal）；测试 `tests/driver-proposal-hook.test.js` 2/2。

### 第六片：默认本地神经嵌入模型（ADR-0073）

- `src/memory/neural-embedding.js`：NeuralLocalEmbedding（multilingual-e5-small MIT INT8 ONNX，384维，onnxruntime-node 1.31.1 + @huggingface/tokenizers 0.2.0，离线 CPU）；e5 query:/passage: 前缀，attention mask mean pooling + L2 normalize；缺失返回 EMBEDDING_MODEL_UNAVAILABLE blocked；MemoryService 自动调用 embedQuery/embedPassage；默认配置 memory.embedding.provider=neural-local；LocalHashEmbedding/hash 仍可显式配置为 fallback。
- 模型资产 provisioning：`scripts/provision-embedding-model.mjs` 固定 SHA-256（model_quantized.onnx f80102d3...、tokenizer 0b44a9d7...、tokenizer_config a1d6bc87...、config cb994552...）；安装到 `$DSH_HOME/cairnline/runtime/embedding-model/e5-small`。
- 实测真实 CPU 推理：`evals/reports/m4-neural-embedding.{json,md}` PASS 6/6（384维、单位范数、中文查询 QEMU 容器隔离 vs 相关/无关 passage：0.8516 vs 0.7352，MemoryService 中文查询 top=相关 QEMU 记录）；单测 `tests/neural-embedding.test.js` 3/3。

### 第七片：真实外部 provider smoke（ADR-0074）

- `scripts/m4-external-provider-smoke.mjs`：从环境变量读取凭据（不打印/不落盘/报告不含 key）；DeepSeek `https://api.deepseek.com` `/chat/completions` 真实回复 `pong`（model=deepseek-flash，usage 14 tokens，755ms）；阿里云百炼 embedding `text-embedding-v3` 真实返回 1024 维向量（283ms）。
- 实测：**PASS 2/2**（deepseekChatSucceeded、bailianEmbeddingSucceeded）；报告 `evals/reports/m4-external-provider.{json,md}`。

### 第八片：SQLite FTS5 记忆索引（ADR-0075）

- `src/memory/sqlite-memory-index.js`：SqliteMemoryIndex（node:sqlite WAL + FTS5 memory_fts）；sync 事务重建、bm25 排序、scope 过滤；MemoryService 可选 index：_save 同步，recall 混合分数加入 fts（0.50 vector + 0.15 lexical + 0.10 fts + 0.15 importance + 0.10 recency），components.fts；插件 apply 创建 `<dataDir>/memory/memory.sqlite` 并注入。
- 证据：`tests/sqlite-memory-index.test.js` 2/2；memory-service 5/5、neural-embedding 3/3 保持通过。
- 尚未完成：sqlite-vec 磁盘向量表（当前向量在内存重算）、memcore 反向 query、memory 工具/UI。

### 第九片：memory/proposals 工具、memcore 只读反向查询、回归门禁 CLI/CI（ADR-0076）

- `cairnline_memory`（remember/recall/forget/consolidate/review/status）与 `cairnline_proposals`（record/list/get/review/status）注册为独立 host 工具；所有策略仍走 MemoryService/ProposalPipeline（secret 拒绝、global pending_review、提案不自动应用）。
- `MemcoreBridge.recall` 只读调用外部 memcore CLI（需 MEMCORE_CLI；未配置明确 MEMCORE_UNAVAILABLE；失败 MEMCORE_QUERY_FAILED；不修改 memcore 仓库/数据）。
- `scripts/regression-gate.mjs --baseline --current [--thresholds] [--min-samples]` + CI baseline self-check step；`evals/baselines/m4-baseline.json` 为部分基线（M3 真实 smoke 汇总 + unmeasured 清单，不宣称全指标已有对比）。
- 证据：memory-service 6/6、neural-embedding 3/3、sqlite-memory-index 2/2、regression-gate 3/3 合计 14/14；live 重载成功。
- 仍未完成：完整 M4 全指标基线（真实 provider cost/latency/retry/human interventions/vanilla A/B）、审核 UI、accepted proposal → PR/eval suite/skill 版本化自动合入、完整政策/兼容矩阵/安全公告文档、3 外部贡献者暂缓。
