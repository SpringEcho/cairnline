# ADR-0095：同预算编排 A/B 基准（single-pass vs verifier-retry vs best-of-N）

状态：Accepted；日期：2026-12-26；里程碑：M4 `0.4.0-alpha.0`

## 背景

ADR-0093 实现了自适应路由、ADR-0094 实现了 best-of-N 执行器，但还没有用真实 provider 在同一预算口径下比较单 pass、验证器重试与 best-of-N。目标不是证明「编排一定更好」，而是建立一个可复现的实验台，诚实地测出：在多难的、可验证的任务上，额外模型调用换来了多少成功率，成本/延迟是多少。

## 实验设计（`scripts/m4-stage5-orchestration-ab.mjs`）

- 真实 DSH headless（0.3.0-rc.2）+ DeepSeek chat API（env-only key，无 key fail-closed exit 2）；worker = 真实 DSH headless CLI run；verifier = **确定性隐藏测试**（不是模型评审），失败时给出具体失败用例作为 evidence。
- 三个臂（同一 task prompt、同一隐藏测试；预算上限 `MAX_CALLS=3` 次模型调用）：
  1. `single-pass`：1 次 worker 调用，然后外部验证（1 call）。
  2. `verifier-retry`：`MissionDriver.runUntilIdle` + `FunctionWorkerAdapter`（DSH CLI）+ `FunctionEvaluator`（隐藏测试）；失败时 evaluator 的 reason/evidence 通过 ADR-0093 的 `verificationFeedback` 注入下一次 prompt；最多 3 次尝试。
  3. `best-of-N`：`BestOfNExecutor` + `WorktreeManager` 隔离候选 worktree；每个候选独立由隐藏测试验证；`candidates=3`、`concurrency=2`、`stopOnPass=true`；赢家保留分支，输家 worktree 清理；最多 3 候选。
- 指标：pass/runs、成功率、平均模型调用数、tokensIn/Out、估算成本（PriceTable，micro-CNY）、每解决任务成本、平均耗时；逐 run 明细及首个失败用例。
- 任务（均在 solution.mjs 导出指定函数，隐藏测试由脚本提供）：
  - `parse-duration`：解析 duration 字符串（多单位、顺序/重复、负号、前后空白、token 间空白（空格/tab/换行）、前导零、每 token ≤1e6、总时长 ≤7 天、非法返回 null）—— 51 hidden cases。
  - `eval-expr`：递归下降算术表达式求值（+ - * / % ^、右结合幂、一元正负、括号、小数/前导点、除以/模零抛错、非法/非有限抛错）—— 48 hidden cases。
  - `semver`：`parseSemver`/`compareSemver`（SemVer 2.0.0 数字/字母数字预发布排序、构建元数据忽略、前导零非法等）—— SEMVER_VALID 12 + SEMVER_INVALID 22 + SEMVER_ORDER 19。
- `--repeats`、`--tasks`、`--out` 可配；`--self-test` 离线验证隐藏用例表、参考解通过、错误/缺失解被拒（6/6 PASS）与 fail-closed。

## 结果（真实运行写入 `evals/reports/m4-stage5-orchestration-ab.json/.md`）

> 以 canonical 报告为准；先导校准结果：三个任务各自单独跑 2 repeats 时 **single-pass 均为 2/2（p=1）**，verifier-retry 也 2/2（均 1 call），best-of-N 均 2/2 但用了 2 calls（首个候选偶发失败，第二候选通过）——即在单日 DeepSeek 模型上这三个自包含规范任务已饱和，单 pass 不失败，编排在成功率上没有可提升空间，只增加调用与成本。

## 诚实结论与下一步

- 这版 pilot 验证了实验台与执行器接线的端到端可用性（真实 API、真实 worktree、真实反馈回路、真实隐藏测试），但**没有找到 p<1 的任务**：三个合成规范任务对 DeepSeek 都太容易。故本轮**不能**宣称 verifier-retry 或 best-of-N 提升了真实任务成功率；相反，在饱和任务上它们只增加调用数/成本（best-of-N 约 2x 调用、更高 tokens 与成本）。
- 下一步必须把任务集换成「单 pass 确实会失败」的真实工程任务（例如带隐藏测试的多文件 bug 修复 / 需要跨文件一致性的重构 / 长链条算法实现），并用 pass@1 校准筛选出 p≈0.3–0.7 的任务集合，再在同预算下比较；否则只会持续得到 no-gap + 开销。这仍是长线 goal 的未完成项。

## 局限

- 任务为自包含合成函数实现，不代表真实仓库任务；两 repeats/任务，单模型单日，无统计显著性。
- 成本为 PriceTable 估算，非账单对账；tokens 来自 DSH `--json` 的 `status/step_end` usage 汇总（不含 session-title 辅助调用）。
- best-of-n 成本上限仍主要靠候选数；未实现按实时 ledger 的硬预算中止（当前 `maxCostMicros` 是批次后检查）。
- verifier 是确定性隐藏测试，只有在真实任务上存在可靠测试覆盖时才可使用；没有验证器的任务不能套用 best-of-N。

## Canonical 结果（2026-12-26，真实 DeepSeek，3 任务 × 2 repeats × 3 臂 = 18 runs）

| Arm | Passed/runs | Success rate | Mean model calls | Tokens in | Tokens out | Total cost (micro-CNY) | Cost per solved | Mean duration ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| single-pass | 6/6 | 1 | 1.0 | 8,966 | 34,660 | 153,236 | 25,539 | 30,487 |
| verifier-retry | 6/6 | 1 | 1.0 | 8,401 | 34,353 | 150,865 | 25,144 | 29,436 |
| best-of-N | 6/6 | 1 | 2.0 | 19,785 | 67,380 | 302,456 | 50,409 | 38,494 |

- 18/18 runs 全过：three synthetic tasks（parse-duration 51 隐藏用例、eval-expr 48、semver 53）对 DeepSeek 全部饱和（p=1），**没有触发 verifier-retry 的任何一次重试**（verifier-retry 每 run 均 1 call；与 single-pass 成功率相同，成本/耗时差异来自采样波动）。best-of-N 每 run 都用了 2 个候选才早停通过，因此模型调用 2x、成本约 2x（302,456 vs 153,236 µCNY）、耗时 +26%。
- **结论：在饱和任务上编排没有成功率收益，只增加成本；本轮未获得 p<1 任务。** 下一步必须换成真实工程任务（带隐藏测试的多文件修复/重构等，先校准筛选出 p≈0.3–0.7 的任务集）再做同预算 A/B；否则只会重复 no-gap + 开销的结论。

## 扩展校准：新增任务仍饱和（2026-12-26 00:55）

- 新增任务 1：parse-csv（36 隐藏用例：BOM、LF/CRLF/裸 CR 拒绝、引号内逗号/换行/CR/双引号转义、空字段、空行、闭合引号后非法字符、未闭合引号）。
- 新增任务 2：eval-expr-deep（53 隐藏用例：在 eval-expr 基础上要求 20,000 层嵌套括号、5,001 个连续一元负号、5,000 个一元正号、5,000 次加法链与 2,500 层括号内幂运算，每个 ≤3s 不栈溢出）。
- 真实 pilot（各 2 repeats × 3 臂）：parse-csv 三臂均 2/2（single-pass 1 call / 45,740 µCNY；verifier-retry 1 call / 47,779；best-of-N 2 calls / 125,203）；eval-expr-deep 三臂均 2/2（single-pass 1 call / 89,194 µCNY；verifier-retry 1 call / 121,867；best-of-N 2 calls / 252,257）。DeepSeek 在显式鲁棒性要求下仍直接写出了迭代/非递归求值器。
- 结论：5 个合成可验证任务（解析器/表达式/语义版本/CSV/深嵌套鲁棒性）对当前模型全部 p=1；探索确认"自包含小规范任务"已饱和，不能用来证明 verifier-retry/best-of-N 的成功率收益。后续 p<1 任务必须来自真实工程仓库（多文件 bug 修复、真实测试套件、跨文件一致性重构），并先以 pass@1 校准筛选。

## 扩展校准 2：combo 合并任务仍饱和（2026-12-26 01:05）

- 新增 `combo` 任务：单个 solution.mjs 同时导出 parseDuration、evaluate、parseSemver、compareSemver、parseCsv，覆盖全部 193 个隐藏用例；evaluate 仍要求 20k 嵌套括号/10k 一元链。`--tasks`/`--arms` 过滤便于校准。
- 真实 pilot（单臂 single-pass，2 repeats）：**2/2 pass（p=1）**；每次约 43k–46k output tokens、180s、~183k–190k µCNY（2 runs 合计 373,494 µCNY，平均 180,080ms）。DeepSeek 一次写出全部五个解析器/求值器并通过 193/193 隐藏用例。
- **结论：六个合成可验证任务（含 combo 合并）全部 p=1；自包含规范实现类任务已彻底饱和，继续加合成规格无助于找到 p<1。**下一步必须构建真实仓库级任务（既有代码库的多文件 bug 修复/特性，隐藏测试针对真实接口交互），先跑 single-pass pass@1 校准到 p≈0.3–0.7，再做同预算三臂 A/B。

## 扩展校准 3：仓库级 bug-fix 任务（repo-interval，2026-12-26 01:11）

- 新增 `scripts/m4-stage5-repo-tasks.mjs` 与任务 `repo-interval`：每个 run 先由 `setup(dir)` 写入一个小型仓库（README 完整半开区间契约、可见测试 `test/visible.test.mjs`、有 bug 的 `src/interval-set.mjs`）；worker 需读 README、运行可见测试并修复；隐藏验收测试 45 项（normalize 空区间/相邻合并/输入不变性、union、half-open intersect、subtract 多段/覆盖/相邻、containsPoint end-exclusive、非法输入抛错）。best-of-N 臂先把 fixture 写入 git repo 初始提交，候选在各自 worktree 修复。
- 真实 single-pass 校准（2 repeats）：**2/2 pass（p=1）**；每次 ~2.3k–2.7k output tokens、~18–20s、13,211/14,884 µCNY（平均 14,048 µCNY/solved，18,721ms）。DeepSeek 直接重写 `interval-set.mjs` 并通过全部 45 隐藏测试。
- 结论：即使换成带 README/可见测试/隐藏契约的仓库级 bug-fix fixture，单次 DeepSeek 仍 p=1；下一步需要更接近真实 SWE 任务的规模（多文件交互、真实依赖、跨模块重构、隐藏集成测试）或更多样的任务集，才能找到 p≈0.3–0.7 的校准区间。
