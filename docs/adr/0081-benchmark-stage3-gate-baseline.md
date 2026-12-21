# ADR-0081：阶段 3 — 冻结基准基线、回归门禁与 Nightly 真实 provider 评测

状态：Accepted；日期：2026-12-21；里程碑：M4 `0.4.0-alpha.0`

> [English](0081-benchmark-stage3-gate-baseline.en.md) | 中文

## 实现

- `scripts/m4-freeze-baseline.mjs`：从 `evals/benchmarks/m4/stage2-summary.json` 冻结正式 `evals/baselines/m4-baseline.json`；要求 7 个类别完整（缺一拒绝冻结）；记录 schemaVersion `cairnline-benchmark-baseline-v1`、commit、DSH/Node、provider、thresholds（maxSuccessDrop 0.05 / maxFalseCompletionRise 0.02 / maxDurationRatio 1.5）、minRuns 3、类别快照、unmeasured、caveat；同时带 `metrics` 供旧 regression-gate CLI 自检。
- `scripts/m4-benchmark-gate.mjs`：比较 baseline 与 current stage2 summary：
  - real A/B `code-repair`、`cross-session-memory`：检查样本 >= minRuns、taskSuccessRate、falseCompletionRate、meanDurationMs；成功率下降超 0.05、假完成上升超 0.02、耗时比 > 1.5 判回归；
  - capability `parallel-conflict`（pass）、`restart-resume`（deterministicPass + realHostKillPass）、`security-policy`（failed=0, passed>=4）、`long-context/compaction`（skillCatalogReductionPct>0、schemaTokens 上升>10% 回归）、`memory-embedding`（pass）必须通过；
  - 缺失类别/非数值指标/无类别（provider 失败）fail-closed；`--deterministic-only` 供普通 CI；`--record-trend` 追加 `evals/benchmarks/m4/trend.json`。
- `.github/workflows/ci.yml`：新增普通 CI step `M4 benchmark gate (deterministic capability baseline)`（无需真实 key）。
- `.github/workflows/m4-benchmark.yml`：`workflow_dispatch` + nightly cron；安装 npm ci + pinned `@deepseek-ai/dsh@0.3.0-rc.2`，provision embedding model，运行 stage1/stage2 真实 DeepSeek benchmark、stage2 report、与冻结 baseline gate，上传 artifacts；需要仓库 secret `DEEPSEEK_API_KEY`。
- `m4-benchmark-report.mjs` 的 pilot baseline 输出改为 `evals/baselines/m4-baseline-pilot.json`，不再覆盖正式 `m4-baseline.json`。
- 初始 `evals/benchmarks/m4/trend.json` 记录首个 PASS snapshot。
- 当前 baseline：commit `e1dccf16def5c8727ce946c65ad1657b38e9d24c`，7 categories，self-check gate PASS。

## 证据

- `node scripts/m4-freeze-baseline.mjs` → frozen baseline 7 categories。
- `node scripts/m4-benchmark-gate.mjs --baseline evals/baselines/m4-baseline.json --current evals/benchmarks/m4/stage2-summary.json --record-trend evals/benchmarks/m4/trend.json` → PASS。
- `node scripts/regression-gate.mjs --baseline evals/baselines/m4-baseline.json --current evals/baselines/m4-baseline.json` → PASS。
- 普通 CI 将运行 deterministic-only gate；nightly 工作流需要配置 `DEEPSEEK_API_KEY` secret。
