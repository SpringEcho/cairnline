# ADR-0087：阶段 4 — long-context / compaction 真实 provider 任务级 A/B（pilot）

- 状态：Accepted
- 日期：2026-12-25
- 里程碑：M4 `0.4.0-alpha.0`

## 背景

- 阶段 3（ADR-0082）的 `unmeasured` 仍把 long-context/compaction 列为只有组件/mock 证据：`evals/benchmarks/m4/stage3-summary.json` 里 `long-context/compaction` 是 mock 类别，没有真实 provider 任务级 A/B。
- DSH 0.3.0-rc.2 自带 `@deepseek-ai/dsh-compaction-basic` 自动压缩：触发阈值 `floor(min(W × thresholdRatio, W − O − headroomTokens))`，默认 `thresholdRatio=0.8`、`headroomTokens=65536`、`retainRatio=0.16`、`auto=true`。官方模型窗口 `W=1,048,576`，默认阈值约 **838,860 tokens**——在「总花费 < ¥1」的 pilot 里不可能自然触发。
- 该自动压缩由 DSH 自己完成：`compaction/start` → LLM 生成 handoff 摘要 → `compaction/summary`（带 summarizer 自己的 `usage`）→ 替换旧区间为 checkpoint → `compaction/end`；`compaction/tool-result-pruner` 还可能先发 `compaction/prune`。summarizer 调用是 direct `ctx.llm.stream`，**不会**出现在 `assistant/message` 事件里。
- Cairnline 的 `src/mission/structured-compactor.js`（`buildStructuredCompaction`/`buildMissionCompaction`）只是确定性摘要构造函数；`cairnline_compact` 工具仅在 `balanced`/`full` preset 暴露，默认 `preset=lean` 不暴露，且本版本没有接入 DSH 的 `compaction-basic` 自动压缩管线。Cairnline 对上下文的影响来自默认 bundle 表面（progressive tool exposure、compact skill catalog、常驻 `memory` 工具、advisory budget ledger、policy 等）。
- 本机已有可用 DeepSeek API key（`~/.dsh/cairnline/secrets/deepseek-bench.key`，运行时仅经环境变量 `DEEPSEEK_API_KEY` 传入，不落盘、不打印）。

## 选项

- **选项 A：不调阈值，用 100 万 token 级长任务等 DSH 默认压缩自然触发。** 优点：完全默认行为。缺点：单 run 成本/时长比 < ¥1 的 pilot 目标高一个数量级以上；**未采用**。
- **选项 B：只做长材料任务、不触发压缩，报告声明「未证明触发 DSH compaction」。** 优点：零配置改动。缺点：无法观察真实压缩对任务的影响；**未采用**。
- **选项 C（采纳）：两侧使用同一组人为调低的真实 `compaction-basic` 配置**（`thresholdRatio=0.012`、`headroomTokens=0`、`retainTokens=2500`、`maxTokens=2000`，解析阈值 **12,582 tokens**），写入两侧 profile 的 `cordis.patch.yml` 并用 `--dump-config` 校验（校验失败即 fail-closed）；任务本身是 32 篇自由文本巡检笔记的跨文件汇总。这是「**同一真实 DSH 自动压缩策略下**，默认 Cairnline bundle 对长材料任务表现 / token 成本的影响」，**不是**「Cairnline 压缩 vs 不压缩」，也不能外推到 DSH 默认阈值。

## 决定

1. **新增 `scripts/m4-stage4-longcontext-ab.mjs`**（真实 provider + 真实 DSH headless 任务级 A/B pilot）：
   - **语料**：`generateCorpus(seed=20261225)` 确定性生成（不写盘真值）：
     - `corpus/notes/A-01.md … A-32.md`：32 篇约 256–359 tokens 的自由文本巡检笔记（共 **10,298 tokens**），每篇含正面叙述 + 2–3 个干扰数字（撤稿的 first pass、从未确认的 provisional、漂移量、诊断计数器、邻站未证实数字等）+ 唯一一句「final confirmed reading」；6 种句式轮换，末尾还有带数字的表单号/日期，防止「取最后一个整数」式捷径。
     - `corpus/prior-register.md`：上一季度登记表，含 3 个 carry-over（`A-07`、`A-18`、`A-29`，其笔记明确写「本季度无确认读数，按 RULES.md §3 沿用登记表」）+ 5 个 `superseded` 干扰行。
     - `RULES.md`：确认读数只认笔记末段明确写出的 final confirmed reading；最终确认读数 ≥ 500 为 escalated；carry-over 规则；`out/audit.json` schema（`readings` 32 个 id → 整数、`escalated` 升序、`escalatedCount`、`escalatedTotal`）。
     - 语料统计：34 个文件、整语料 **10,902 tokens** / 43,705 bytes；`corpusHash=85d43e1ecdba272b60ce06fd82607999afe4f5f6342beee342c4e2d9c09464ff`；真值 `escalatedCount=17`、`escalatedTotal=11215`（仅存在脚本内，不写入工作区）。
   - **任务 prompt**（英文，约 700 字符）：读 `RULES.md`；逐个小组阅读笔记；每组后更新 `work/state.json`；写 `out/audit.json` 后回复 done。已用 `detectLongTask`（`src/autopilot/auto-pilot.js`）自检确认**不触发** Cairnline Auto-Pilot 关键词注入，避免任务被 mission 通知混淆；正式运行 6 个 run 的 `user/message` 来源统计均为 `user:1` + DSH 自己的 `runtime-context`/`skill-catalog`/`compact-checkpoint`，无 `cairnline-autopilot` 注入。
   - **外部验收 `checkAudit(dir, truth)`**：只读磁盘 `out/audit.json`；`readings` 必须恰为 32 个 id 且全部等于真值整数、`escalated` 为 final ≥ 500 的 id 集合、`escalatedCount`、`escalatedTotal` 正确；`pass = 进程 exit 0 且验收通过`；`falseCompletion = 进程 completed 但验收失败`。不信任模型自述。
   - **计量**：`usageFromEvents` 统计 `assistant/message` 的 usage；`compactionStats` 统计 `compaction/start|summary|end|summary-error|prune`，把 `compaction/summary` 里 summarizer 的 usage 加到 `tokensIn/tokensOut/cacheReadTokens/cacheWriteTokens/usageRequests/costMicros`（否则会漏掉约 1/3 成本）；每 run 记录 `mainUsage`/`compactionUsage`、compaction 计数、`shadowedTokens`、每次 summary 的 token 估计、错误消息、`firstRequestTokens/peakRequestTokens/requests/messageSources`、`toolCalls`（只数 `tool/call`，含 byName）、`infraRetries/providerError/timedOut`。
   - **隔离与健壮性**（沿用 stage 3 纪律）：每次调用新建临时 `DSH_HOME`/`DSH_AGENTS_HOME`；独立 workdir；profile `m4s4-vanilla` / `m4s4-cairnline`（后者 `plugin add <repo>`）；两侧写入完全相同的 `compaction-basic` patch 并校验；key 仅 env；输出尾部 `[redacted]`；`isTransientProviderFailure`（超时/非零退出+error/TRANSPORT 等）重试，默认 `--max-attempts 2`、退避 2s×attempt、重试前重置 workdir 并重新生成同一语料；`--repeats`（默认 3）、`--timeout`（默认 420000 ms）、`--out`（默认 `evals/reports/m4-stage4-longcontext-ab.json`，`.md` 同名）。
   - **fail-closed**：无 key → exit 2、stderr 明确 `DEEPSEEK_API_KEY missing (env only); ... fail-closed ... --self-test`、**不写任何报告**；compaction 配置注入/校验失败 → 抛错、不写报告、exit 1；真实报告与 self-test 报告互不覆盖。
   - **`--self-test`**（无 key、无网络、不启动 DSH）：14 项检查——任务/prompt 形状与不触发 Auto-Pilot；语料确定性、规模（≥8000 tokens 且 +基础 prompt 超过 12,582 阈值）与结构；真值一致性（escalated 派生、carry-over 在登记表中、干扰行不等于 Q4 读数）；夹具初始不通过 / 理想输出通过 / 单个读数改错、escalated 错误、缺字段、坏 JSON、缺文件、缺 reading、多余顶层键被正确判定；`scoreRun`；main+compaction usage 提取与 off-peak 价格算术；无 usage 不编造、错误事件计数；聚合（含 compaction 与 `compactionUsage` 回退）；compaction patch YAML 与 `dumpHasCompactionPolicy`；凭据 fail-closed；瞬时错误分类。自检报告 kind 为 `m4-stage4-longcontext-ab-selftest`、`realProvider:false`，不含 `tasks/runs`，默认写到 `evals/reports/m4-stage4-longcontext-ab.selftest.json/.md`。
2. **产出 `evals/reports/m4-stage4-longcontext-ab.json/.md`**（`kind: m4-stage4-longcontext-ab`、`realProvider: true`、`pilot: true`）：每任务×变体聚合表、compaction 观测表（含真实 summarizer tokens）、compaction 错误消息、每次 run 表、caveat。
3. **测试 `tests/m4-stage4-longcontext-ab.test.js`**：16 个用例覆盖语料/验收/真值/评分/usage+compaction/聚合/主策略 overlay/成本/凭据/`--self-test`（进程内 + 子进程，沙箱 EPERM 时 skip）/无 key fail-closed（进程内 + 子进程）/重试分类/markdown 渲染。
4. **不改** gate/baseline/package.json/README/m4-gates/其他 ADR；本切片仅交付 pilot 证据，不接入门禁。

## 后果

- **正面**：long-context/compaction 首次具备真实 provider 任务级 A/B 与真实 DSH 自动压缩观测；summarizer usage 被正确计入 tokens/cost；语料确定性可复现（同 seed → 同 hash）；无 key 绝不产生「看起来像真实数据」的文件。
- **负面 / 局限**：
  - 样本小：每变体 3 次、单模型 `deepseek-flash`、单日、单任务；无统计显著性，不构成稳定性能声明。
  - 阈值人为调低（12,582 vs 默认 ~838,860 tokens），压缩频率远高于默认配置；结论仅适用于该 pilot 配置，**不能外推**到 DSH 默认阈值行为。
  - `costMicros` 是官方 `PriceTable` 对 session 事件 usage 的估算（off-peak 计价，含 cacheRead），不含 `session-title` 辅助调用，未与 provider 账单对账。
  - DSH 的压缩尝试可能被自身守卫拒绝（`summary is not smaller than the shadowed content (...)`，或 `summarization truncated at the token cap (incomplete checkpoint)`），此时会消耗一次 summarizer 调用但不改变上下文，导致后续 peak request tokens 超出阈值。
  - 任务压力取决于 agent 的读取方式（可以并行/批量读），compaction 次数、summarizer 输出长度随模型行为波动。
- **未完成 / 范围外**：未接入 gate/baseline/CI；未做更大语料、更多模型、DSH 默认阈值或 Cairnline `preset=balanced/full`（暴露 `cairnline_compact`）的实验；`structured-compactor` 仍未接入 DSH 自动压缩后端。

## 真实运行注记（2026-12-25 晚）

- **环境**：DSH `0.3.0-rc.2`、Node `v26.15.0`、`deepseek-official/deepseek-flash`（DSH 默认）、`https://api.deepseek.com/anthropic`；`node scripts/m4-stage4-longcontext-ab.mjs --repeats 3 --timeout 420000 --max-attempts 2`；22:17 +08:00 生成报告（off-peak 计价）。**6/6 run 完成、exit 0、0 次瞬时重试、0 次超时、0 次 provider error、0 次 false completion、32/32 读数全部正确**。
- **聚合（每变体 3 runs）**：

| Variant | Passed/runs | Mean duration ms | Tokens in (uncached) | Tokens out | Cache read | Total input | Usage requests | Tool calls | Cost (micro-CNY) | Cost (CNY) | Mean cost/run (micro-CNY) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| vanilla | 3/3 | 64,827 | 124,455 | 37,512 | 755,968 | 880,423 | 82 | 149 | 289,623 | 0.2896 | 96,541 |
| cairnline | 3/3 | 71,203 | 103,045 | 41,630 | 469,888 | 572,933 | 51 | 133 | 278,963 | 0.2790 | 92,988 |

  - 合计 **568,586 micro-CNY = ¥0.5686**（< ¥1 目标）。Cairnline/vanilla 比值：成本 0.96x、未缓存输入 0.83x、cache read 0.62x、总输入 0.65x、输出 1.11x、usage requests 0.62x、平均耗时 1.10x（方差大：vanilla 47.7/58.9/87.9 s，cairnline 60.8/75.1/77.7 s）。双方满分，n=3，不构成性能结论。
  - **成本结构**：compaction summarizer 调用占 vanilla 成本约 103,662/289,623 ≈ 35.8%、cairnline 约 101,139/278,963 ≈ 36.3%；summarizer 输出 tokens 分别为 23,627 与 23,238，**超过主 agent 的输出**（13,885 / 18,392）——真实压缩的主要输出开销在摘要本身。
- **每 run**：

| Variant | Repeat | Duration ms | Tokens in | Tokens out | Cache read | Cost micro-CNY | Usage requests | Compaction summaries | Compaction errors | First req tokens | Peak req tokens |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| vanilla | 1 | 47,729 | 31,008 | 7,915 | 147,456 | 65,617 | 16 | 4 | 2 | 6,824 | 13,307 |
| vanilla | 2 | 58,872 | 38,780 | 12,340 | 261,632 | 93,373 | 28 | 6 | 1 | 6,824 | 12,997 |
| vanilla | 3 | 87,881 | 54,667 | 17,257 | 346,880 | 130,633 | 38 | 9 | 1 | 6,824 | 12,993 |
| cairnline | 1 | 60,770 | 37,314 | 15,147 | 142,464 | 100,751 | 17 | 6 | 0 | 6,657 | 12,551 |
| cairnline | 2 | 75,105 | 33,271 | 14,968 | 176,128 | 96,666 | 19 | 5 | 2 | 6,657 | 13,918 |
| cairnline | 3 | 77,734 | 32,460 | 11,515 | 151,296 | 81,546 | 15 | 4 | 5 | 6,657 | 18,314 |

- **Compaction 观测（`compaction/*` 会话事件）**：vanilla 3/3 run 出现压缩：starts 23、**accepted summaries 19**、错误 4（3/3 run 有失败尝试）、prunes 0、shadowed tokens 64,650、summarizer 未缓存输入 5,401 / 输出 23,627 / cache read 187,648；cairnline 3/3 run 出现压缩：starts 22、**accepted summaries 15**、错误 7（2/3 run 有失败尝试）、prunes 0、shadowed tokens 64,318、summarizer 未缓存输入 4,949 / 输出 23,238 / cache read 161,920。`compact-checkpoint` user/message 数分别等于 accepted summaries；**无** `cairnline-autopilot` 或其他 Cairnline 注入。错误消息两类：`summary is not smaller than the shadowed content (...)`（摘要不比被遮蔽区间小，DSH 丢弃为空操作）与 `summarization truncated at the token cap (incomplete checkpoint)`（2000 token 上限截断）。
  - 因此本报告可声明：**这是 long-context 真实任务级 pilot，且真实触发了 DSH `compaction-basic` 自动压缩**（在两侧同一组人为调低的阈值下），而非「未证明触发 compaction」。它**没有**证明 DSH 默认阈值下的压缩行为，也不是「Cairnline 压缩 vs 不压缩」。
- **意外发现**：
  1. DSH 的压缩 summarizer 输出非常长（单次约 1,000–1,900 tokens），在 `maxTokens=2000` 下有时触顶被拒（`summarization truncated at the token cap`），偶发 `summary is not smaller than the shadowed content`；被拒的压缩不改变上下文，cairnline r3 因此 peak request 达到 18,314 tokens（> 触发阈值 12,582）。
  2. 调试中曾把 `maxTokens` 设为 1024：summarizer 几乎每次被截断拒绝（vanilla 16 starts / 2 accepted，cairnline 9 starts / 2 accepted），上下文反而膨胀到 28,408 tokens；最终定为 2000 才使压缩稳定生效。这一参数敏感性说明「压缩阈值/摘要上限」本身就是需要报告的实验条件。
  3. 调试基线（`maxTokens=2000`、1 repeat）：vanilla ¥0.1299 / 71.7 s，cairnline ¥0.0731 / 67.5 s，双方 32/32；与正式 3 repeats 的量级一致（正式单 run vanilla ¥0.066–0.131、cairnline ¥0.082–0.101）。
  4. Cairnline 侧 0 次 `cairnline_*` 工具调用（模型只用 read/write/pwsh/glob）；两侧首请求 prompt 仅差 ~167 tokens（vanilla 6,824 vs cairnline 6,657），差异主要来自轨迹波动而非 bundle 专属能力。Cairnline 侧 `write` 调用更多（22 vs 5），与 prompt 建议「每组后更新 work/state.json」一致；vanilla 更多用 `edit`。
- **验证**：`node --check scripts/m4-stage4-longcontext-ab.mjs`、`node --check tests/m4-stage4-longcontext-ab.test.js` 通过；`node scripts/m4-stage4-longcontext-ab.mjs --self-test` → **14/14 PASS**；`node --test tests/m4-stage4-longcontext-ab.test.js` → **16 pass / 0 fail / 0 skipped**；无 key 直接运行 → exit 2、不写报告（单测覆盖进程内与子进程）。
- **未做**：未修改 gate/baseline/package.json/README/m4-gates/其他 ADR；未与 provider 账单对账；未重冻结基线。

## 主线集成注记（2026-12-25 第二轮）

- `scripts/m4-stage4-report.mjs` 已把本报告折入 `evals/benchmarks/m4/stage4-summary.json`（`long-context/compaction` 变为 `kind: real-ab`，status no-gap，保留 compaction 明细与 caveat）；`evals/baselines/m4-baseline.json` 已于 2026-12-25T14:18:45.145Z 从 stage4-summary 重冻结（6 个 real-AB、samples 25、五阈值 1.5）；gate 对 stage4-summary PASS（同源自检），trend 追加 1 条（现 4 条）。`package.json` 已加 `benchmark:m4-stage4-longcontext`；`.github/workflows/m4-benchmark.yml` 已加 stage-4 真实步骤（仍 manual-only）。
- 仍未做：DSH 默认 ~839k 阈值行为、统计显著性/多模型、账单对账。
