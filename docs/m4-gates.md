# M4 进度与验收（`1.0.0` 目标）

> **模型自述（外部不信任）**：本页的状态、验收与“已完成/PASS”结论是我（模型）的第一人称自述，不是独立外部审计结论。外部读者不应直接信任这些自述；请以 git 提交、CI 运行日志、可复现命令及原始报告为准。

- 开始日期：2026-12-20；当前开发版本：`0.4.0-alpha.0`
- M3 状态：`0.3.0-beta` 条件收口（第二台物理干净机器安装测试、3 个外部贡献者按用户决定暂缓；真实 DeepSeek chat 与阿里云百炼 embedding 已真实调用 PASS）。
- M4 `1.0.0` 尚未满足全部退出标准；本页只列已实测完成项与仍未完成项。

## DESIGN §14 M4 关键交付

Memory seam 与本地实现 + memcore 桥、评测回归门禁、失败→提案流水线、模型分层路由与降级、完整政策页面与文档。

退出标准：全部目标指标有基线对比；文档、贡献指南、兼容矩阵、安全公告流程就绪；至少 3 个外部贡献者合入（用户暂缓）。

## 已完成（均有提交与测试/验收证据）

| 切片 | 内容 | 证据 |
|---|---|---|
| ADR-0068 Memory Service | `remember/recall/forget/consolidate/review/export/status`；scope/kind/refs/source/confidence/importance/topic/TTL；secret 扫描拒绝且审计不含内容；精确/近邻去重；topic 冲突并存；global pending_review；混合召回 vector+lexical+importance+recency；持久化 records/audit | `tests/memory-service.test.js` 6/6 |
| ADR-0069 失败→提案 | `ProposalPipeline`：失败归类 → pending_review draft（eval-case/skill-draft/policy-rule/context-adjustment），evidence+targetVersion；人工 accept/reject；accepted 仍 `applied:false`，不自动改策略/技能 | `tests/proposal-pipeline.test.js` 3/3 |
| ADR-0070 回归门禁 | `evaluateRegressionGate`/`assertRegressionGate`：成功率/恢复率/假完成/成本/错误/重试/延迟/token/人工干预阈值；缺失指标 skipped；无可比指标或样本不足 fail-closed；`EVAL_REGRESSION_GATE_FAILED` | `tests/regression-gate.test.js` 3/3 |
| ADR-0071 模型分层路由/降级 | `TieredModelRouter` strong/standard/cheap；不可用或 budget.pressure>=threshold 降级并记录 tried；allowDegradation:false 抛 `MODEL_DEGRADATION_REQUIRED`；hardExceeded 抛 `MODEL_BUDGET_BLOCKED`；全不可用 `MODEL_UNAVAILABLE` | `tests/model-tiers.test.js` 3/3 |
| ADR-0072 memcore 导出桥 + driver 失败 hook | `MemcoreBridge.exportReadOnly` approved JSONL、pending 排除、二次敏感扫描、不写 memcore DB；`MissionDriver({proposalPipeline})` 自动捕获 worker/evaluator error 与 verdict fail 为 pending_review 提案 | memory tests 6/6；`tests/driver-proposal-hook.test.js` 2/2 |
| ADR-0073 默认本地神经嵌入 | **multilingual-e5-small（MIT）INT8 ONNX，384 维**；onnxruntime-node 1.31.1 + @huggingface/tokenizers 0.2.0；e5 query:/passage: 前缀、masked mean pool + L2；缺失 blocked；默认 `memory.embedding.provider=neural-local`；SHA-256 provisioning | 真实 CPU smoke PASS 6/6：中文查询相关 0.8516 vs 无关 0.7352，MemoryService top 命中；`tests/neural-embedding.test.js` 3/3；报告 `evals/reports/m4-neural-embedding.*` |
| ADR-0074 真实外部 provider | DeepSeek chat（`https://api.deepseek.com`，回复 pong，usage 14，755ms）+ 阿里云百炼 `text-embedding-v3`（1024 维，283ms）；凭据仅环境变量，不落盘/不打印 | `scripts/m4-external-provider-smoke.mjs` PASS 2/2；报告 `evals/reports/m4-external-provider.*` |
| ADR-0075 SQLite FTS5 记忆索引 | `SqliteMemoryIndex` node:sqlite WAL + FTS5；事务 sync/BM25/scope/重开；MemoryService 保存同步 FTS，recall 加入 fts 分量；插件创建 `<dataDir>/memory/memory.sqlite` | `tests/sqlite-memory-index.test.js` 2/2 |
| ADR-0076 工具 + memcore 反向查询 + 回归 CLI/CI | `cairnline_memory`、`cairnline_proposals` 工具（已列入 Cairnline own tools，避免渐进披露误 deny）；`MemcoreBridge.recall` 只读调用外部 memcore CLI（需 `MEMCORE_CLI`，未配置/失败显式错误，不修改 memcore）；`scripts/regression-gate.mjs` + CI baseline self-check；部分基线 `evals/baselines/m4-baseline.json` | 定向测试合计 14/14；CI 全量通过 |

## 仍未完成 / 未达标

- **完整 M4 目标指标基线对比**：`evals/baselines/m4-baseline.json` 仅部分基线（samples=1, taskSuccessRate=1, falseCompletionRate=0, crashRecoveryRate=1 等来自确定性验收），`unmeasured` 仍包括 costPerTask/meanRetries/p95LatencyMs/meanPromptTokens/meanHumanInterventions 以及完整 vanilla DSH vs Cairnline A/B；回归门禁 CI 目前只做 baseline self-check，未接真实全量指标报告。
- **审核 UI**：memory/proposals 已有工具/API，但没有独立面板 UI；accepted proposal 只记录 `applied:false`，没有自动生成 PR / eval suite / skill 版本化文件的流程。
- **sqlite-vec 磁盘向量表**：当前向量仍按内容重算（内存 cache），FTS5 已落 SQLite；DESIGN 的“向量索引 sqlite-vec 或等价本地方案”目前用 JSON store + 内存向量 + SQLite FTS5 混合，不是 sqlite-vec 持久向量索引。
- **完整政策页面/兼容矩阵/安全公告流程收口**：已有 `docs/policy`? 当前政策实现与 `docs/compatibility.md`、`SECURITY.md` 存在，但尚未完成 M4 要求的完整政策页面审阅与安全公告发布流程演练。
- **3 个外部贡献者合入**：用户明确暂缓（当前 Cairnline 尚无其他使用者，后续升级后再讨论），不伪造。
- **所有 M4 真实 provider 成本/延迟/重试/人工干预数据基线**：尚未测量。

## 当前结论

M4 的代码能力已落地大部分（Memory + neural embedding + FTS5 + proposals + regression gate + tiered routing + memcore bridge + tools + real provider smoke）；但 **M4 `1.0.0` 退出标准尚未全部满足**：完整全指标基线、审核 UI/accepted proposal 实操流程、完整政策/安全流程文档与外部贡献者仍待收口。版本保持 `0.4.0-alpha.0`，不宣称 `1.0.0`。
