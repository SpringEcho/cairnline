# ADR-0097：真实仓库级 p<1 任务上的同预算 A/B —— verifier-retry 2/2 vs single-pass 0/2 vs best-of-N 0/2

状态：Accepted；日期：2026-12-26；里程碑：M4 `0.4.0-alpha.0`

## 背景

ADR-0095 的六个合成规范任务（单函数解析器/表达式/CSV/深嵌套/combo）对 DeepSeek 全部饱和（p=1）：single-pass 不失败，verifier-retry 不触发重试，best-of-N 仅增加 2x 成本。ADR-0095 结论指出必须用真实仓库级任务校准出 p<1，再做同预算三臂 A/B。本轮新增 `repo-bestofn` 任务并得到真实的 p<1 证据。

## 任务设计（`scripts/m4-stage5-repo-tasks.mjs` 的 `repo-bestofn`）

- `setup(dir)`：用 `git archive 9c4c00c` 解包 Cairnline 真实仓库快照（该 commit 尚无 Best-of-N 实现），写入 `TASK.md`（ADR-0094 设计：`BestOfNExecutor`、`MissionDriver.runBestOfN`、`AutoPilotRunner.runBestOfN`、`src/index.js` 导出）。工作区包含真实的 `src/mission/*`、`src/autopilot/*`、既有测试与架构。
- Worker：真实 DSH headless 0.3.0-rc.2 + DeepSeek chat，在快照目录中读 TASK.md/既有代码，新增 `src/mission/best-of-n.js` 并修改 `driver.js`/`auto-runner.js`/`index.js`。
- 隐藏验收：项目真实测试 `tests/best-of-n.test.js`（5 个测试：隔离 worktree 早停/分数选择、stopOnPass=false 全量与 cost-cap、MissionDriver 权威 attempt/evaluation、失败证据回灌下一轮、AutoPilotRunner 合并赢家分支）。verifier 运行 `node --test tests/best-of-n.test.js`，失败时提取失败断言文本作为 evidence。
- 三臂同预算（模型调用上限 3 次）：single-pass 1 次；verifier-retry 经 `MissionDriver.runUntilIdle` + `verificationFeedback` 最多 3 次；best-of-N 经 `BestOfNExecutor` + 隔离 worktree 最多 3 候选、早停、无反馈。

## 真实结果（2 repeats/arm，DeepSeek chat，canonical 报告 `evals/reports/m4-stage5-repo-bestofn-ab.json/.md`）

| Arm | 通过/运行 | 成功率 | 平均调用 | Tokens in | Tokens out | 总成本 µCNY | 每解决成本 µCNY | 平均耗时 ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| single-pass | 0/2 | 0% | 1 | 149,453 | 124,232 | 741,490 | n/a | 267,467 |
| verifier-retry | **2/2** | **100%** | 2 | 273,141 | 119,627 | 865,091 | 432,546 | 339,543 |
| best-of-N | 0/2 | 0% | 3 | 520,522 | 322,740 | 2,150,774 | n/a | 546,701 |

- single-pass 两次都失败在隐藏测试 2（`stopOnPass=false` 全量评估/成本上限的候选记账），单次即通过其余核心流程——是一个真实、可复现的 p<1（p=0）任务。
- verifier-retry 两次都恰用 **2 次模型调用**通过：第一次的隐藏测试失败 evidence 经 `verificationFeedback` 注入第二次 prompt，第二次修正了缺陷。相对 single-pass 总成本 +16.7%（865,091 vs 741,490 µCNY），每解决任务 432,546 µCNY。
- best-of-N 两次都失败，且 3 个独立候选全部重复同一个误解（无反馈，仅相关采样）；总成本 2,150,774 µCNY（≈2.9x single-pass），解决 0 个。
- **结论：在 p<1 的真实可验证仓库任务上，验证器证据驱动的重试是决定性的；best-of-N 若没有验证器反馈，只会为相关候选重复付费。** 这也把 ADR-0093 的路由判断坐实：只有可验证任务才值得重试，且有失败证据回灌时提升最大。

## 证据与测试

- 新增 repo-bestofn fixture 测试（`tests/m4-stage5-orchestration-ab.test.js` 5/5：seeds snapshot、初始快照缺少 best-of-n 实现且 hidden tests 拒绝它）；全量 `node --test` **355/355 pass**；`check.mjs` **204 JS modules**；`eval.mjs` exit 0。
- 报告：`evals/reports/m4-stage5-repo-bestofn-ab.json` / `.md`。

## 局限

- 2 repeats/arm、单模型单日，样本小、无统计显著性；single-pass 运行于同批校准 pass（verifier 的失败文本提取在之后增强，只影响重试反馈细节，不影响 pass/fail 判定）。
- 任务基于 Cairnline 自身历史快照（commit `9c4c00c`），隐藏测试即项目真实测试 `tests/best-of-n.test.js`；不是独立第三方 SWE-bench 任务，但包含真实多文件架构、既有接口与真实回归约束。
- best-of-N 失败是"无反馈 + 相关误差"的表现；如果候选采用更高温度或异构提示/模型，可能减少相关性（未测）。verifier-retry 反馈能覆盖本任务的规范理解偏差，不代表所有任务都可用（需要可行动的失败证据）。
- 成本为 PriceTable 估算，非账单；tokens 来自 DSH `--json` status/step_end usage（不含 session-title）。

## Mission-level runtime evidence

- verifier-retry arm r1/r2 在 `MissionRuntime`/`MissionDriver.runUntilIdle` 中均为 task completed，`retries=1`、`feedbackDeliveries=1`（第一次失败 evaluation 的 evidence 进入第二次 attempt），model calls=2；最终 verdict pass。
- single-pass r1/r2 均为单个 worker 调用、最终隐藏测试失败；best-of-N r1/r2 均 `candidatesStarted=3`、全部候选重复同一 stopOnPass/cost-cap 误解。
- 这些字段保存在 `evals/reports/m4-stage5-repo-bestofn-ab.json` 的 runs 中并在 `.md` 逐 run 表展示，作为 mission-level 真实验收证据。

## Pilot baseline summary

- 派生摘要写入 `evals/baselines/m4-orchestration-pilot.json`（kind `m4-orchestration-pilot`，含 source report sha256、任务元数据、三臂汇总、finding/caveat）；它**不是**冻结回归门禁基线（不参与 eval gate），仅作为真实编排 A/B 证据基线。
- `tests/m4-stage5-orchestration-ab.test.js` 新增防漂移测试：baseline 三臂指标必须与 canonical report 完全一致。
