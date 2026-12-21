# ADR-0076：M4 工具注册、memcore 反向查询与回归门禁 CI 接入

> [English](0076-memory-tools-memcore-query-regression-cli.en.md) | 中文

- 状态：Accepted；日期：2026-12-21；里程碑：M4 `0.4.0-alpha.0`

## 实现

### 1. `cairnline_memory` / `cairnline_proposals` 工具（`src/index.js`）

- `cairnline_memory`（host independent）：
  - actions：remember / recall / forget / consolidate / review / status；
  - remember 支持 scope/kind/content/summary/refs/source/topic/importance/approved；仍走 MemoryService 敏感拒绝、去重、conflict、global pending_review；
  - recall 返回 id/scope/content/source/refs/score；
  - forget/consolidate 保留审计无内容；review 处理 global pending；status 返回计数。
- `cairnline_proposals`：
  - actions：record / list / get / review / status；
  - record 生成 pending_review 提案（applied=false）；review 仅人工 accept/reject；不会自动应用。
- 注册到 `ctx.tools.register` 列表；`toolDefinitions` deps 传入 `memory, proposals`。

### 2. MemcoreBridge 只读反向查询

- `MemcoreBridge.recall(query,{k=5,cliPath=process.env.MEMCORE_CLI,execImpl=spawnSync,timeoutMs=15000})`：
  - 未配置 `MEMCORE_CLI` 返回 `{ok:false,code:'MEMCORE_UNAVAILABLE'}`，不冒充可用；
  - 配置后调用外部 memcore CLI `search <query> --k <k>`（只读），成功返回 `{ok:true,query,k,output,readOnly:true}`；失败 `MEMCORE_QUERY_FAILED`；
  - **不修改 memcore 仓库/数据**；用户提醒的 memcore GitHub 同步仅在需要改动 memcore 时适用，本桥不触碰 memcore 代码。
- 证据：`tests/memory-service.test.js` 现 6/6（新增 recall 未配置/成功/失败路径；read-only）。

### 3. 回归门禁 CLI + CI 接入 + 部分基线

- `scripts/regression-gate.mjs --baseline <json> --current <json> [--thresholds <json|file>] [--min-samples N]`：
  - 读 `{metrics:{...}}` 或扁平 JSON；调用 `evaluateRegressionGate`；打印 result JSON；失败退出 1；参数缺失退出 2。
- `.github/workflows/ci.yml` 新增 step：`Regression gate smoke (baseline self-check)` 运行 `node scripts/regression-gate.mjs --baseline evals/baselines/m4-baseline.json --current evals/baselines/m4-baseline.json`（确保 CLI/workflow 在双平台真实执行）。
- `evals/baselines/m4-baseline.json`：**部分基线**（由 M3 真实 QEMU 并行修复 4/4、restart 10/10、clean-room 6/6 汇总 samples=1, taskSuccessRate=1, falseCompletionRate=0, crashRecoveryRate=1, meanToolErrors=0, securityLeaks=0）；`unmeasured` 明确列出 costPerTask/meanRetries/p95LatencyMs/meanPromptTokens/meanHumanInterventions 与完整 vanilla DSH vs Cairnline A/B 尚未测量。该基线不是“全部 M4 指标已有基线对比”的声称。

## 证据

- 测试：memory-service 6/6、neural-embedding 3/3、sqlite-memory-index 2/2、regression-gate 3/3 合计 14/14 通过；`scripts/regression-gate.mjs` baseline self-check 通过；`scripts/check.mjs` 通过；插件热重载验证成功。
- 仍未完成：完整 M4 全指标基线（真实 provider 成本/延迟/重试/人工干预/vanilla A/B）、审核 UI（当前只有工具/API）、accepted proposal → PR/eval suite/skill 版本化自动合入流程、完整政策/兼容矩阵/安全公告文档、3 外部贡献者尚未达成。
