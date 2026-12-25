# ADR-0098：第二个真实仓库级 p<1 任务 repo-guard 复现验证器重试优势

状态：Accepted；日期：2026-12-26；里程碑：M4 `0.4.0-alpha.0`

## 背景

ADR-0097 在 repo-bestofn（Cairnline 9c4c00c 快照）上得到 single-pass 0/2、verifier-retry 2/2、best-of-N 0/2。为了排除单任务偶然性，本轮新增第二个真实仓库级 p<1 任务 `repo-guard` 并复跑同预算三臂 A/B。

## 任务 `repo-guard`（`scripts/m4-stage5-repo-tasks.mjs`）

- Fixture：`git archive fe59b30` 解包 Cairnline 真实仓库快照（当时只有 ADR-0092 的基础敏感文件守卫）；写入 `TASK.md`（当前 ADR-0096 全文，含 extraPaths 与 Windows NTFS ADS 追加）。
- Worker（真实 DSH headless + DeepSeek chat）需修改 `src/policy/sensitive-files.js`、`src/policy/engine.js`、`src/index.js`：扩展凭据位置/分类、shell/helper/subagent 委派检测、`sensitiveFiles.extraPaths` 与 Windows ADS 后缀处理。
- 隐藏验收：当前项目真实守卫测试 `tests/sensitive-file-guard.test.js` + `tests/sensitive-file-guard-hardening.test.js`（共 11 tests）。失败时提取断言文本作为 evaluator feedback。
- 三臂同预算（模型调用上限 3）：single-pass 1 次；verifier-retry 经 `MissionDriver.runUntilIdle` + `verificationFeedback`；best-of-N 经 `BestOfNExecutor` 隔离 worktree 最多 3 候选、无反馈、早停。

## 真实结果（2 repeats/arm，DeepSeek chat，canonical `evals/reports/m4-stage5-repo-guard-ab.json/.md`）

| Arm | 通过/运行 | 成功率 | 平均调用 | Tokens in | Tokens out | 总成本 µCNY | 每解决成本 µCNY | 平均耗时 ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| single-pass | **0/2** | 0% | 1 | 118,087 | 74,388 | 460,921 | n/a | 158,583 |
| verifier-retry | **2/2** | **100%** | 2 | 168,817 | 70,790 | 504,339 (+9.4%) | 252,170 | 170,075 |
| best-of-N | **0/2** | 0% | 3 | 315,167 | 226,411 | 1,376,546 (≈3.0x) | n/a | 335,168 |

- single-pass 两次都失败在隐藏测试 `sensitiveFiles.extraPaths adds user-defined literal and regex paths...`；p<1（p=0）可复现。
- verifier-retry 两次都恰用 **2 次模型调用**通过：`retries=1`、`feedbackDeliveries=1`（第一次失败 evidence 注入第二次 attempt 后修复 extraPaths 缺陷）。
- best-of-N 两次 3 个候选全部重复同一 extraPaths 误解，无反馈下 0/2，成本约 3.0x single-pass。

## 结论

- 第二个独立真实仓库任务**复现了 ADR-0097 的结论**：在有可行动失败证据的 p<1 可验证任务上，verifier-driven retry 用很小的额外成本（+9.4%）把 0/2 提升到 2/2；best-of-N 无反馈只是为相关采样付费（≈3x 成本，0/2）。
- 证据基线：`evals/baselines/m4-orchestration-guard-pilot.json`（由 canonical report 派生，带 drift test；非冻结回归门禁基线）。

## 局限

- 2 repeats/arm 小样本；单模型单日；任务基于 Cairnline 自身历史快照而非第三方 SWE-bench；成本为 PriceTable 估算。
- 两个任务都是"已有明确测试合同的多文件实现/修复"，反馈之所以有效是因为隐藏测试失败信息可直接定位缺口；若反馈不可行动或任务无可靠验证器，结论不能直接外推。
