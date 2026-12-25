# M4 Stage-1 默认短任务开销归因（Cairnline vs vanilla DSH）

- 数据源：`evals/reports/m4-real-task-ab.json`（`kind=m4-real-task-ab-stage1-pilot`，generatedAt 2026-12-21T04:42:57Z，DSH 0.3.0-rc.2，DeepSeek chat，5 个小文件任务 × 3 repeats × 2 variants，双方均 15/15 通过）。
- 目标：回答「Cairnline 多出的输出 token、耗时与成本来自哪里」；只使用已有真实数据，不用 mock 数字冒充真实归因。
- 结论先行：现有 JSON 只能证明**差距高度集中在 multi-file-create 一个任务**，且**不是单纯多跑了工具轮次**——每请求输出 token 也明显更高；它**不能**证明是某个 `cairnline_*` 工具、规划文本或 schema 开销导致。+54% 输出 token 在 n=3/任务、方差翻倍的样本下也不是稳健估计。本轮可安全落地的只是默认常驻工具面的固定提示开销（见 ADR-0083），**不能宣称已解决 +54%**。

## 1. 数据可用粒度（先划边界）

`runs[]` 每条仅含：`taskId, variant, repeat, status, exitCode, verdict, falseCompletion, durationMs, tokensIn, tokensOut, cacheReadTokens, usageRequests, costMicros, expected, checkPass, stderrTail, stdoutTail`。

- **没有**：逐次工具调用（工具名/次数/参数）、逐请求 usage、assistant 文本/推理块拆分、session 事件数、ledger 按账户的 own/aux 拆分。
- `usageRequests` 由脚本 `sessionUsage()` 统计「带 usage 的 `assistant/message` 事件数」，≈ 模型补全次数；**不是工具调用次数，也不是任务步数**。
- `stderrTail` 仅保留末尾 300 字符，部分含 `dsh: reasoning:` 片段，只能作线索，不能当全量 trace。
- `tokensIn` 是 usage 的 input（未命中缓存部分），缓存读取单列在 `cacheReadTokens`；报告未记录 cache write。

## 2. 总量对比（15 runs/变体）

| 指标 | vanilla | Cairnline | 差值 | 相对变化 |
|---|---:|---:|---:|---:|
| tokensOut 合计 | 2590 | 3989 | +1399 | **+54.0%** |
| tokensIn 合计 | 13837 | 13769 | −68 | −0.5% |
| cacheReadTokens 合计 | 288512 | 324224 | +35712 | +12.4% |
| usageRequests 合计（模型补全次数） | 44 | 47 | +3 | +6.8% |
| 每次请求平均输出 token | 58.9 | 84.9 | +26.0 | +44.1% |
| durationMs 合计 | 133489 | 161962 | +28473 | +21.3% |
| 平均每次运行耗时 ms | 8899 | 10797 | +1898 | +21.3% |
| costMicros 合计（估算） | 29968 | 36211 | +6243 | +20.8% |
| tokensOut 均值 ± 样本标准差 | 172.7 ± 84.5 | 265.9 ± 173.4 | +93.2 | — |
| tokensOut 中位数 | 138 | 228 | +90 | +65.2% |

## 3. 每任务对比（每格为 3 次 repeat 合计）

| 任务 | tokensOut（差值） | tokensIn | usageRequests | cacheRead | durationMs（差值） | costMicros |
|---|---:|---:|---:|---:|---:|---:|
| create-file | 371 → 517（+146，+39.4%） | 2367 → 2423 | 7 → 8 | 45312 → 54528 | 25070 → 28638（+3568） | 4757 → 5582 |
| edit-file | 531 → 801（+270，+50.8%） | 3062 → 2792 | 11 → 10 | 72704 → 69248 | 26743 → 33131（+6388） | 6640 → 7381 |
| create-json | 561 → 509（−52，−9.3%） | 2483 → 2294 | 7 → 7 | 45312 → 47488 | 25155 → 26705（+1550） | 5634 → 5280 |
| append-file | 541 → 638（+97，+17.9%） | 3362 → 3142 | 12 → 11 | 79360 → 75904 | 28829 → 31868（+3039） | 7113 → 7212 |
| multi-file-create | 586 → 1524（**+938，+160.1%**） | 2563 → 3118 | 7 → 11 | 45824 → 77056 | 27692 → 41620（**+13928，+50.3%**） | 5824 → 10756 |

## 4. 已证实（直接来自 JSON 字段或确定性代码检查）

1. **差距集中在一个任务**：multi-file-create 贡献了全部输出增量 1399 中的 938（**67.0%**）、耗时增量 28473 中的 13928（**48.9%**）、成本增量 6243 中的 4932（**79.0%**）。剔除该任务后：输出 2004 → 2465（+23.0%），耗时 +13.7%，成本 +5.4%，补全次数 37 → 36（−2.7%）。
2. **「多跑了轮次」不足以解释输出增量**：补全次数只 +3（+6.8%）；edit-file 与 append-file 都是**少一次**补全却输出 +50.8% / +17.9%，create-json 补全次数相同却输出 −9.3%。每次请求平均输出 58.9 → 84.9（+44.1%），说明单次回复/单次工具调用参数本身更长。
3. **最大单次运行是一次工具执行自纠错**：Cairnline multi-file-create r3 为 810 输出 token / 4 次补全 / 15948ms / 4914 micro-CNY（vanilla 同任务最高 326 / 3 次 / 10768ms）。其 `stderrTail` 的推理片段明说 `Add-Content '' didn't add newline. Let's write exact bytes via .NET WriteAllText`——至少这一次多出的输出/轮次来自写文件失败后的重试与验证，而不是总结陈词。JSON 未记录它用的工具名。
4. **输入侧没有被放大**：真实运行 tokensIn −0.5%；mock 的常驻工具 schema +138 token（+2.6%）相对每请求数百输入 token + 6.5k 左右 cached 前缀是很小的量，且方向只影响输入，不能直接解释输出 +54%。skill catalog 压缩（mock 1150 → 396，−65.6%）也只作用在输入侧。
5. **Auto-Pilot 注入可排除（按当前代码）**：用 `detectLongTask` 跑这 5 条 prompt，全部 score=2、detected=false（阈值 4、且需 ≥2 个 signal），默认 assist 模式下不会创建 mission 或注入 notice。因此这 5 个短任务不存在 Auto-Pilot 提示词导致的额外输出（前提是该次运行使用同一检测逻辑）。
6. **推理/自检在 Cairnline 尾部样本中更常见（弱证据）**：15 条 `stderrTail` 里出现 `dsh: reasoning:` 的，Cairnline 12 条 vs vanilla 6 条；提到 read 的 9 vs 4，提到 glob 的 2 vs 0，提到 verify 的各 5 条。因尾部被截断到 300 字符，只能说明 Cairnline 侧更常把「先读/先 glob/再验证」的推理留到输出尾部，**不能**据此给出步骤计数。
7. **样本方差大**：每任务仅 3 次 repeat，tokensOut 标准差 84.5 → 173.4，>300 输出的运行 2 次 vs 4 次。+54% 的均值差被个别长运行主导（最大一次占 Cairnline 总输出的 20.3%），不能当作稳定因果效应。

## 5. 推测（需要 trace 级插桩才能定论）

1. **常驻工具面变宽可能改变模型行为**：Cairnline 把 24 → 29 个常驻工具（多出 memory/compact/mission/workflow 等 10 个自有工具、隐藏 5 个非 core 原生工具），可能让模型更倾向先规划、先读/glob、再写、再验证。没有工具调用记录，无法判断这些运行是否调用过任何 `cairnline_*` 工具；`usageRequests` 也不区分工具名。
2. **多出的「输出」可能主要是推理与工具参数，不是面向用户的总结**：`tokensOut` 统计所有 `assistant/message` 的 outputTokens，包含 reasoning 与 write/edit/pwsh 的参数 JSON。multi-file-create r3 的推理片段与 810 token 符合「重试写文件」而非「写总结」，但拆分需要逐块内容。
3. **辅助模型调用可能混入**：DSH 的 session-title/auto-review 等辅助调用若写入同一 session，会计入 tokensOut/usageRequests；报告没有 ledger 账户拆分，无法确认存在或排除。默认短任务预计很少，但这是零证据项。
4. **采样随机性与模型输出长度漂移**：同一任务、同一补全次数下输出差距很大（vanilla create-json r2 174 vs r3 65，均 2 次补全；Cairnline multi r1 401/3 次 vs r2 313/4 次），提示模型自身波动或温度效应可能占相当比例。需要用更多 repeats 或配对重复实验区分。
5. **耗时增量部分来自工具执行而非模型**：durationMs 是端到端进程耗时，含 DSH 启动与工具执行；cacheRead +12.4% 与补全次数 +6.8% 一致地指向额外轮次重读前缀，但没有逐工具计时，无法把 +28473ms 分给模型、工具或启动。

## 6. 与默认工具面减负的关系

- mock A/B 的 schema 差值（24→29 工具、5318→5456 token、+138）在真实 A/B 中最多是每请求约 +138 token 的缓存前缀成本，量级远小于观测到的输出/耗时差；它不是 +54% 输出 token 的来源。
- ADR-0083 把默认档改为 `lean`（base 5 + memory 常驻）后，新的 headless mock A/B 实测（`evals/reports/ab-mock-after-overhead.json`）：Cairnline 25 个常驻工具 / 5064 schema token（vanilla 24 / 5318；skill catalog 396 vs 1150）。相对记录中的 29 / 5456 是 **−4 工具、−392 token（−7.2%）**，比 vanilla 低 254 token（−4.8%）；显式 `balanced`/`full` 语义不变，`cairnline_memory` 仍常驻可发现可调用（stage-2 的 cross-session-memory 能力不受影响）。
- 这是**降低固定提示开销**的改动，不是对 +54% 的修复；真实效果必须在补齐 trace 后用真实 API 重测。

## 7. 下一步需要什么插桩

1. 在真实 A/B 清理临时目录前保留（或解析后写入报告）每次运行的 session `jsonl.zstd`：至少提取每个 `assistant/message` 的 `purpose`、usage 拆分（input/output/cacheRead/cacheWrite）、文本块、reasoning 块、`tool-call` 块（工具名 + 参数序列化后的估算 token）。
2. 每次运行新增字段：`toolCalls: [{name, count, argTokens}]`（区分 `cairnline_*` 与 DSH 原生工具）、`assistantTurns: [{purpose, tokensOut, textTokens, reasoningTokens, toolArgTokens}]`、`sessionEvents`、`ledgerAccounts: {own, aux}`、`autoPilotNotice: bool`。
3. 统计每个工具的调用次数与失败/重试次数（尤其 write/edit/pwsh/apply_patch），并把端到端耗时拆出启动、模型请求、工具执行三段。
4. 重跑时把 repeats 提高到每任务 ≥5–7 次（或在同任务内做配对），并报告每任务的中位数与 bootstrap CI；只有那时才能判断 +54% 是否稳定，以及 `lean` 默认档对真实耗时/输出有无可测影响。

## 8. 2026-12-25 真实复测（instrumented）

> 本节用带 trace 插桩的真实 provider 复测数据回答上面的问题。第 1–7 节保留为对 2026-12-21 旧 pilot 的历史分析（旧报告已归档到 `evals/reports/archive/2026-12-21-pilot/`）；**当前数字以本节为准**。

- 数据源：规范报告 `evals/reports/m4-real-task-ab.json/.md`（5 个小文件任务 × 3 repeats × 2 variants = 30 runs）与扩展报告 `evals/reports/m4-stage1-ab-extended.json/.md`（同 5 任务 × 6 repeats × 2 variants = 60 runs），均由 `scripts/m4-real-task-ab.mjs` 于 2026-12-25 生成。环境：DSH 0.3.0-rc.2；Node v26.15.0；DeepSeek chat API（`https://api.deepseek.com/anthropic`，响应模型 `deepseek-flash`）；凭据仅环境变量；`costMicros` 为官方 `PriceTable` 估算，不是账单对账。
- 新增插桩：从每次运行的 DSH session 日志提取 assistant 内容块长度——reasoning chars、text chars、tool-call arg chars，以及工具调用名计数与 tool errors；报告 md 末尾新增归因表。**chars 是内容块字符长度（诊断用），不是 token 数**；provider 的 output token 还包含隐藏 reasoning 与格式开销，两者不可直接换算。

### 8.1 总量（每 variant）

| 报告 | Variant | 通过 | 均耗时 ms（sd） | tokensIn | tokensOut | cost micro-CNY（均值/run） |
|---|---|---:|---|---:|---:|---:|
| canonical（3 repeats，30 runs） | vanilla | 15/15 | 8216（1941） | 13882 | 2638 | 30068（2005） |
| canonical（3 repeats，30 runs） | Cairnline | 15/15 | 9085（2860） | 13441 | 2831 | 30404（2027） |
| extended（6 repeats，60 runs） | vanilla | 30/30 | 8097（1637） | 27642 | 5278 | 60444（2015） |
| extended（6 repeats，60 runs） | Cairnline | 30/30 | 8449（1140） | 26173 | 5795 | 60257（2009） |
| 合并派生（45 runs/variant，非新测量） | vanilla | 45/45 | 8137（1723） | 41524 | 7916 | 90512 |
| 合并派生（45 runs/variant，非新测量） | Cairnline | 45/45 | 8661（1884） | 39614 | 8626 | 90661 |

合并行由 canonical 与 extended 的原始计数/均值按运行数简单相加、加权平均得到（总量直接相加；均值 = 两报告均值按 15:30 加权），不是第三次独立测量。双方假完成均为 0。

### 8.2 trace（session 日志内容块字符长度，非 token）

| 报告 | Variant | Assistant msgs | Reasoning chars | Text chars | Tool-call arg chars | Tool calls | Tool errors | Tool calls by name |
|---|---|---:|---:|---:|---:|---:|---:|---|
| canonical | vanilla | 43 | 2562 | 60 | 3103 | 30 | 0 | pwsh×4, read×9, write×14, edit×3 |
| canonical | Cairnline | 44 | 3600 | 103 | 3021 | 30 | 0 | write×10, read×12, glob×2, edit×2, apply_patch×3, pwsh×1 |
| extended | vanilla | 89 | 6337 | 120 | 4991 | 65 | 0 | write×28, read×22, glob×1, edit×4, pwsh×8, apply_patch×2 |
| extended | Cairnline | 85 | 7418 | 120 | 6470 | 60 | 0 | write×19, read×28, edit×5, apply_patch×6, pwsh×2 |
| 合并派生（非新测量） | vanilla | — | 8899 | 180 | 8094 | 95 | 0 | — |
| 合并派生（非新测量） | Cairnline | — | 11018 | 223 | 9491 | 90 | 0 | — |

### 8.3 合并派生比值与解读

| 指标 | vanilla | Cairnline | 相对变化（Cairnline ÷ vanilla） |
|---|---:|---:|---|
| 平均耗时 ms | 8137 | 8661 | 1.06x（耗时略高） |
| tokensIn | 41524 | 39614 | 0.95x（输入略低） |
| tokensOut | 7916 | 8626 | 1.09x |
| costMicros（估算） | 90512 | 90661 | 1.00x（基本持平） |
| reasoning chars | 8899 | 11018 | +23.8% |
| text chars | 180 | 223 | 原始值，量很小 |
| tool-call arg chars | 8094 | 9491 | +17.3% |
| tool calls | 95 | 90 | −5.3% |
| tool errors | 0 | 0 | 均为 0 |

1. **旧 pilot 的差距没有以同等幅度重现**：旧报告是 +21% 耗时（+21.3%）、+20.8% 成本、+54.0% 输出 token；本次合并 45 runs/variant 为耗时 1.06x、成本 1.00x、输出 token 1.09x、输入 token 0.95x，全部 45/45 通过、假完成 0、工具错误 0。默认减负（`lean`）后，真实成本已与 vanilla 基本持平（90661 vs 90512 micro-CNY，+0.16%）。
2. **仍有少量输出/推理开销**：合并 reasoning chars +23.8%（11018 vs 8899）、tool-call arg chars +17.3%（9491 vs 8094），同时 tool calls −5.3%（90 vs 95）——说明 Cairnline 侧的推理文本更长、每次工具调用的参数平均更长（合并均值约 9491/90 ≈ 105.5 vs 8094/95 ≈ 85.2 chars/call，派生值），而调用次数并没有更多。两份报告的耗时/成本方向不完全一致（canonical：耗时 8216→9085 = 1.11x、成本 30068→30404 = 1.01x、tokensOut 2638→2831 = 1.07x；extended：8097→8449 = 1.04x、成本 60444→60257 = 1.00x、tokensOut 5278→5795 = 1.10x，均由上表原始数字直接相除）。所以能说的只是「成本基本持平、残余少量输出/推理开销（reasoning chars 高约 24%）」，**不能宣称 +54% 或残余开销已被完全消除**。
3. **与旧分析的关系**：第 2–5 节基于旧 pilot（multi-file-create 占输出增量 67.0% 等）的结论只对 2026-12-21 数据成立；本次带 trace 的真实复测没有重现同等幅度的总量差距，且 trace 显示两侧 tool calls 几乎相同（95 vs 90）、tool errors 均为 0，旧 pilot 中「写文件失败后的重试」是否仍存在，本次数据没有给出同类证据。schema 固定提示开销的下降（mock：25 tools / 5064 tokens，比 vanilla 5318 低 254）是输入侧的小量；本次真实 tokensIn 也是 0.95x，方向一致但量级很小，仍不能把输出侧残余归因于 schema。
4. **局限**：n 仍小（每 variant 3 或 6 repeats；合并 45 runs/variant 是两份同模型同日数据的相加，不是独立重复），单模型（DeepSeek chat / `deepseek-flash`）、单日、同类机器；均值差被方差主导（合并 sd 1723 / 1884），无置信区间、无统计显著性、无多模型复现。chars 不是 token，reasoning/text/tool-arg chars 不能相加得到 tokensOut，也没有逐请求 usage 或逐工具计时，无法把耗时拆成启动/模型/工具三段或对残余 reasoning 增量做因果归因。`costMicros` 是 PriceTable 估算，未与 provider 账单对账。后续需要更多 repeats/跨日、多模型、逐请求与逐工具 trace 才能判断残余开销是否稳定及来源。
