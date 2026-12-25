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

## 2026-12-25 现状注记

> 以下为事后核实的实际状态，不修改上文 2026-12-21 的原始决策记录；与上文不一致处以本注记为准。

- `.github/workflows/m4-benchmark.yml` 目前**只有 `workflow_dispatch` 手动触发**，没有 nightly cron（工作流标题也写明 manual）。上文「`workflow_dispatch` + nightly cron」「nightly 工作流」是当时的计划表述；nightly 定时真实评测尚未接线，待仓库配置 `DEEPSEEK_API_KEY` secret 后再接入。
- `evals/benchmarks/m4/trend.json` 现有 **3 条**记录：2026-12-21T11:42:00.963Z **FAIL**（汇总字段缺失，被 fail-closed 拦截）→ 2026-12-21T11:42:40.988Z **PASS** → **2026-12-25T13:41:33.284Z PASS**（baselineCommit `64b0915…`，gaps=[cross-session-memory]、noGaps=[code-repair, parallel-conflict, restart-resume]、cairnlineOnly=[security-policy]，regressions/errors 均为空；这是对同源冻结基线的门禁自检，deterministic-only gate 未写入 trend）。上文「初始 trend.json 记录首个 PASS snapshot」只描述了 PASS 这一条，实际首条是 FAIL；独立回归证据仍需下一次真实重跑对冻结基线。
- 阈值与门禁已由 ADR-0082（2026-12-25）扩展：`scripts/m4-benchmark-gate.mjs` 默认阈值新增 `maxCostRatio:1.5`、`maxTokensOutRatio:1.5`（`baseline.thresholds` 可覆盖），并对升级为 real-AB 的 `parallel-conflict`/`restart-resume` 增加处理；阶段 3 真实 A/B 脚本与离线自检见 `docs/adr/0082-stage3-real-provider-ab-cost-thresholds.md`。
- 冻结基线 `evals/baselines/m4-baseline.json` 在本注记最初写下时（2026-12-25 傍晚前）仍是 2026-12-21 快照（commit `e1dccf16…`，7 类），当时因无 `DEEPSEEK_API_KEY` 未重跑。**当晚第一轮更新**：API key 到位后 stage-1/stage-2 已重跑、stage-3 真实 A/B 已完成（12/12 PASS，0 kill-missed，0 retries），基线于 2026-12-25T13:34:18.969Z 从 `evals/benchmarks/m4/stage3-summary.json` 重新冻结（commit `64b091500c2c6d6a29f1993644da9ccc21b1dcda`，`dirty: true`，7 categories、4 个 real-AB：`code-repair`、`cross-session-memory`、`parallel-conflict`、`restart-resume`、thresholds 五项均 1.5 含 `maxCostRatio`/`maxTokensOutRatio`、metrics.samples 12）；gate 对 `stage3-summary.json` PASS；`trend.json` 当时 3 条（2026-12-21 的 FAIL→PASS 两条 + 2026-12-25T13:41:33.284Z PASS）。**更晚的第二轮并行升级更新（2026-12-25）**：基线已于 2026-12-25T14:18:45.145Z 从 `evals/benchmarks/m4/stage4-summary.json` 再次重冻结（commit `64b0915…`，`dirty: true`，7 categories、**6 个 real-AB**：`code-repair`、`cross-session-memory`、`parallel-conflict`、`restart-resume`、`long-context/compaction`、`security-policy`，thresholds 五项均 1.5，metrics.samples 25 / taskSuccessRate 0.9167 / falseCompletionRate 0，unmeasured 更新）；gate 对 `stage4-summary.json` PASS；deterministic-only gate 对 `stage2-summary.json` PASS；`trend.json` 当时 4 条（2026-12-21 FAIL→PASS 两条 + 13:41:33.284Z PASS + 14:18:51.407Z PASS stage-4 自检）。**第三轮更新（2026-12-25 深夜）**：`scripts/m4-benchmark-gate.mjs` 的 cost/tokensOut 改为 **per-run 均值比**（修复不同 runs 下用总计数误报回归）并加单测；fresh stage2（5 repeats）对旧基线独立 gate **PASS**（trend 14:45:58.651Z，独立证据）；v2 security 对含 v0 指标的旧基线 **FAIL**（costRatio=4.494x、tokensOutRatio=5.761x、durationRatio=2.693x；trend 15:07:22.723Z）；freeze `minRuns` bug 误报 insufficient runs（trend 15:07:23.426Z FAIL，已修 `minRuns = 最小 runs = 3`）；基线最新为 **2026-12-25T15:07:31.634Z** 从 `evals/benchmarks/m4/stage4-summary.json` 重冻结（commit `64b0915…`，`dirty: true`，7 categories、6 个 real-AB、minRuns 3、thresholds 五项均 1.5、**metrics.samples 29 / taskSuccessRate 0.9667 / falseCompletionRate 0**、unmeasured 更新为：默认阈值长上下文行为、安全通用证明（sensitive-file ask 仅部分有效/静态守卫非完整沙箱）、账单对账、人工干预、标注语料召回、统计显著性/多模型）；重冻后 gate 自检 PASS（15:07:32.031Z）。**`trend.json` 现有 8 条**：2026-12-21 FAIL→PASS 两条 + 13:41:33.284Z PASS（stage3 自检）+ 14:18:51.407Z PASS（stage4 v0 自检）+ **14:45:58.651Z PASS（fresh stage2 独立回归，独立证据）** + **15:07:22.723Z FAIL（v2 security 成本/延迟真实回归，显式接受并重冻）** + **15:07:23.426Z FAIL（freeze bug，已修）** + 15:07:32.031Z PASS（重冻自检）；deterministic-only gate 未写入 trend。

## 追加：M4 benchmark workflow 回归测试 + 无 secret dispatch 验证（2026-12-26）

- 新增 `tests/m4-benchmark-workflow.test.js`：断言 nightly cron `17 18 * * *` 与 workflow_dispatch 存在；`Check DEEPSEEK_API_KEY secret` 预检（step env 注入 secret、写 GITHUB_OUTPUT has_key true/false、::notice）；除 checkout/预检/upload 外每一步（含 setup-node）均带 `if: steps.secret.outputs.has_key == 'true'`；任何 `if:` 行不直接引用 `secrets.`；upload 使用 `if: always()`；stage-1..4/聚合/门禁步骤均存在。
- 真实 dispatch 验证：workflow_dispatch run `51854441117`（08ca148，无 secret）预检 success、stage 全部 skipped、upload success、job success；push CI run `51854430652` windows/ubuntu 均 success。
