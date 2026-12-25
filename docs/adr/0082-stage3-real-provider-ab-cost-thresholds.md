# ADR-0082：阶段 3 — 真实 provider 任务级 A/B（并行冲突 / 重启续跑）与成本、输出 token 门禁

状态：Accepted；日期：2026-12-25；里程碑：M4 `0.4.0-alpha.0`

## 背景

- 阶段 2 的真实 provider 任务级 A/B 只覆盖 `code-repair` 与 `cross-session-memory`；`parallel-conflict` 与 `restart-resume` 只有组件级/确定性证据，不能回答「同一用户目标交给 vanilla DSH 与 DSH+Cairnline，最终交付是否不同」。
- 冻结基线 `evals/baselines/m4-baseline.json`（ADR-0081）只门禁成功率、假完成率、耗时；成本与输出 token 不在门禁内，回归可能以「更贵/更啰嗦」的形式漏过。
- 本机没有 `DEEPSEEK_API_KEY`，因此本 ADR 只交付可运行脚本与离线自检，不写入任何真实评测数字。

## 选项

- 选项 A：把 `parallel-conflict`/`restart-resume` 继续留在组件级证据。优点：零成本；缺点：永远无法回答任务级「Cairnline 更强」是否成立。
- 选项 B（采纳）：在真实 DSH headless + 真实 DeepSeek provider 上做任务级 A/B；vanilla 允许自己的单 agent 串行策略，不因缺少 worktree 判输；外部验收只检查最终文件；`restart-resume` 中途 `taskkill /T /F`（非 Windows 用进程组 `SIGKILL`），再以同一 DSH session 续跑。缺点：需要真实 key 与小样本重复，成本有噪声。
- 成本门禁：选项 A 只报警（warning）；选项 B（采纳）在 baseline 与 current 都带数值型成本/输出 token 时按比值判回归，缺字段向后兼容，字段存在但非数值直接报错。

## 决定

1. **新增 `scripts/m4-stage3-ab.mjs`**（真实 provider + 真实 DSH headless 任务级 A/B）：
   - 类别 `parallel-conflict`：夹具初始化 `registry.json`（`{"items":[]}`）、`shared.txt`（`initial`）、`TASKS.md`、`verify.mjs`；一个用户级目标要求完成 4 个子项、在共享 `registry.json` 中登记全部 4 个 id、把共享 `shared.txt` 改成 `header`/`footer` 两行。提示明确允许串行或并行；vanilla 用自己的单 agent 串行方式完成即可通过，不因没有 worktree/merge queue 判输。
   - 类别 `restart-resume`：提示要求顺序完成 3 步（`notes/input.txt` → `out/derived.txt` → `out/final.json`）。运行器轮询到 `notes/input.txt` 且会话日志已落盘后立即杀进程树（Windows `taskkill /PID <pid> /T /F`，非 Windows `process.kill(-pid,'SIGKILL')`），记录 `kill.killed/killMissed/sessionPersistedBeforeKill`；随后用 `--session-id <id>` 对**同一 DSH headless session** 发送续跑提示。经查 `@deepseek-ai/dsh-headless` 0.3.0-rc.2 官方支持 `--session-id` 采纳已持久化会话、`--json` 输出 NDJSON（首个 `session` 事件带 `sessionId`，末尾 `final.reason`）；因此 **vanilla 侧也存在官方 resume 路径**，两侧使用同一续跑机制，不是 Cairnline 独占能力。续跑未发生（`killMissed` 或拿不到 session id）的 run 记为 fail 并单独计数，不伪造通过。
   - 验收：`check(dir)` 只读最终文件内容（不信任模型自述、不执行夹具内 `verify.mjs` 作为判定）；`falseCompletion = 进程 completed 且外部验收失败`。
   - 隔离纪律沿用 stage 2：每次运行新建临时 `DSH_HOME`/`DSH_AGENTS_HOME`、独立 workdir、超时、`--profile m4s3-vanilla` / `m4s3-cairnline`（后者 `plugin add <repo>`），凭据仅从 `process.env.DEEPSEEK_API_KEY` 读取，不落盘不打印（错误与输出尾部做 `[redacted]`）。
   - 无 key 时 fail-closed：退出码 2，stderr 明确 `DEEPSEEK_API_KEY missing (env only); ... fail-closed ... --self-test`，不写任何报告。
   - 计量：从 `$DSH_HOME/sessions` 下会话日志的 `assistant/message` usage 聚合 `tokensIn/tokensOut/cacheReadTokens/cacheWriteTokens/usageRequests`；`costMicros` 使用官方 `PriceTable`（路由 `deepseek-official/deepseek-flash`，与 stage 1/2 一致，是估算而非账单）。`restart-resume` 的续跑阶段按同一会话日志的 usage 差值计量。每个 run 记录 `taskId/variant/repeat/status/exitCode/durationMs/tokensIn/tokensOut/costMicros/verdict/falseCompletion/checkDetail/kill/resume` 等字段；聚合输出每个任务×变体的 `runs/passed/successRate/taskSuccessRate/falseCompletionRate/meanDurationMs/totalTokensIn/totalTokensOut/totalCostMicros/meanCostMicrosPerRun`，写入 `evals/reports/m4-stage3-ab.json` 与同名 `.md`。
   - 运行方式（未来配置 key 后）：`node scripts/m4-stage3-ab.mjs --repeats 3`（可选 `--timeout 180000`、`--out ...`）。
   - `--self-test`：无 key、无网络、不启动 DSH 进程；校验任务定义、夹具可建/初始不通过/理想输出通过/篡改失败、kill 触发条件、`scoreRun`/`usageFromEvents`/`aggregateRuns` 纯函数、`buildStage3Summary` 折叠与拒绝非真实报告、缺 key 凭据检查 fail-closed。
2. **扩展 `scripts/m4-benchmark-gate.mjs`**：
   - 默认阈值新增 `maxCostRatio: 1.5`、`maxTokensOutRatio: 1.5`，可被 `baseline.thresholds` 覆盖。
   - 对 real-AB 类别（原有 `code-repair`、`cross-session-memory`，以及被升级为 real-AB 证据的 `parallel-conflict`、`restart-resume`）：当 current 与 baseline 都有数值型 `totalCostMicros`（或 `costMicros`）、`totalTokensOut`（或 `tokensOut`）时计算 `costRatio`/`tokensOutRatio`，超过阈值记入 `regressions`（metric 为 `costRatio`/`tokensOutRatio`）；`checked` 始终记录 `costRatio`、`tokensOutRatio`（无法计算为 `null`）及两侧数值。
   - 缺字段（不存在、`undefined`、`null`）不 fail：跳过该比值。字段存在但非数值（字符串、NaN 等）→ `errors`，整体 FAIL；基线侧同理报错。
   - 旧类目 + 旧基线仍 PASS：`node scripts/m4-benchmark-gate.mjs --baseline evals/baselines/m4-baseline.json --current evals/benchmarks/m4/stage2-summary.json` → PASS（stage2 summary 无 cost 字段，`costRatio=null`；有 `totalTokensOut`，两侧相同 → `tokensOutRatio=1`）。
   - `parallel-conflict`/`restart-resume` 在 current 中出现 `runs`+`taskSuccessRate` 时视为 real-AB；若冻结基线仍只有能力证据（无真实指标），按绝对阈值门禁（`successRate >= 1 - maxSuccessDrop`、`falseCompletionRate <= maxFalseCompletionRise`）并记录 warning，不做耗时/成本/token 比值，保持旧基线可用；能力字段（`pass`/`deterministicPass`/`realHostKillPass`）由 stage3 聚合保留。
   - 纯逻辑导出 `evaluateBenchmarkGate`、`cli`、`readAliasMetric` 等；CLI 仅在直接执行时运行，输出 JSON 结构与原有一致（仅 `thresholds` 增加两个默认键、real-AB `checked` 增加比值字段）。
3. **新增 `scripts/m4-stage3-report.mjs`**：读取 `evals/reports/m4-stage3-ab.json` 与现有 `evals/benchmarks/m4/stage2-summary.json`，把 stage-3 真实 A/B 折叠为新的 `evals/benchmarks/m4/stage3-summary.json` + `stage3-report.md`（不覆盖 stage2 summary / 冻结基线；stage2 类别原样保留，仅替换 `parallel-conflict`、`restart-resume` 为真实 A/B 条目并合并原能力字段）。只接受 `kind: 'm4-stage3-ab'` 且 `realProvider: true` 且有 runs 的报告；self-test 报告、空 runs、缺任务/变体一律拒绝且不写任何文件。未跑真实 provider 时仓库不新增任何 summary 数据文件。
4. **测试**：`tests/m4-benchmark-gate.test.js`（成本比超阈值/输出 token 比超阈值判回归、未超阈值通过、阈值覆盖、缺字段向后兼容、别名、非数值报错、能力类目升级 real-AB、CLI 对冻结基线 PASS）；`tests/m4-stage3-ab.test.js`（任务夹具外部验收、纯函数、`--self-test`、无 key fail-closed、stage3 聚合与拒绝自检报告）。有子进程的 CLI 用例在沙箱 `spawn EPERM` 时显式 skip，同等行为由进程内 `cli()` 调用覆盖。

## 后果

- 正面：`parallel-conflict` 与 `restart-resume` 首次具备真实 provider 任务级 A/B 脚本与夹具；成本/输出 token 进入门禁；旧基线与旧 summary 保持兼容；无 key 时不会产生任何「看起来像真实数据」的文件。
- 负面/未验证：当前环境无 `DEEPSEEK_API_KEY`，`node scripts/m4-stage3-ab.mjs --repeats 3` 的真实结果、真实成本与区分度**尚未测过**，不得引用任何真实评测数字；`restart-resume` 的 kill 时机依赖轮询到 `notes/input.txt`，极快完成时可能出现 `killMissed`（记为 fail 并计数）；`costMicros` 是 PriceTable 估算，未与 provider 账单对账；样本小（默认 3 次/变体），不构成统计显著性结论；`parallel-conflict` 中 Cairnline 是否真正并行取决于模型是否调用相应能力，脚本不对其施加额外提示或保证。
- 未完成/范围外：未改 `src/`、`package.json`、`README.md`、`docs/m4-gates.md`、CI workflow 与既有 stage2 报告/基线；新脚本的 npm script 入口与 nightly workflow 接入由主线完成（`node scripts/m4-stage3-ab.mjs`、`node scripts/m4-stage3-report.mjs`、`node scripts/m4-benchmark-gate.mjs --current evals/benchmarks/m4/stage3-summary.json` 可直接调用）。
- 证据（离线，仅脚本/自检，不是评测数字）：`node scripts/m4-stage3-ab.mjs --self-test` → 13/13 通过；`node --test --test-isolation=none tests/m4-benchmark-gate.test.js tests/m4-stage3-ab.test.js` → 20 pass / 0 fail / 2 skipped（skip 为沙箱 spawn EPERM 的子进程 CLI 用例，进程内同路径用例已通过）；`node scripts/m4-benchmark-gate.mjs --baseline evals/baselines/m4-baseline.json --current evals/benchmarks/m4/stage2-summary.json` → PASS。

## 主线集成注记（2026-12-25）

- `package.json` scripts 已加入：`benchmark:m4-stage3`、`benchmark:m4-stage3-report`、`benchmark:m4-stage3-selftest`。
- `.github/workflows/ci.yml` 已加入离线 self-test step；`.github/workflows/m4-benchmark.yml` 已加入 stage-3 真实 A/B、聚合与对冻结节线的门禁 step（workflow 仍为 `workflow_dispatch` manual-only，待 `DEEPSEEK_API_KEY` secret 配置后才可能定时运行）。
- 仍未做：真实 provider 运行、基线重冻结；`costMicros` 仍是 PriceTable 估算。

## 真实运行注记（2026-12-25 晚）

> 以下取代上文「主线集成注记」中「仍未做：真实 provider 运行、基线重冻结」的当时状态。

- **真实运行**（DeepSeek chat / `deepseek-flash`，DSH 0.3.0-rc.2，Node v26.15.0，凭据仅环境变量，`costMicros` 为 PriceTable 估算）：`evals/reports/m4-stage3-ab.{json,md}`，3 repeats/variant，12 runs 全部 PASS，0 kill-missed，**0 retries**。`parallel-conflict`：vanilla 3/3、12328 ms、tokensIn 5846 / tokensOut 1616、cost 14360；Cairnline 3/3、11899 ms、tokensIn 4940 / tokensOut 1242、cost 11436 → 耗时 0.97x、成本 0.80x、输出 0.77x，no-gap（双方满分；n=3 不构成稳定性能声明）。`restart-resume`：vanilla 3/3、19767 ms、tokensIn 5624 / tokensOut 2931、cost 20075；Cairnline 3/3、23290 ms、tokensIn 6558 / tokensOut 3486、cost 23411 → 耗时 1.18x、成本 1.17x、输出 1.19x，no-gap（双方满分；对两侧都中途杀进程树并经 DSH 官方 `--session-id` 续跑同一 headless session，kill-missed 0/6）。
- **首轮事故与修复**：首次 stage-3 3-repeat 运行结果 **MIXED**——`parallel-conflict` Cairnline 2/3、`restart-resume` Cairnline 0/3 且 `killed=false`。排查为**瞬时 provider 传输故障**（stdout/stderr 含 `TRANSPORT: DeepSeek Messages transport failed`、`could not reach https://api.deepseek.com/models`），不是 Cairnline 逻辑失败。`scripts/m4-stage3-ab.mjs` 已加瞬时错误重试：`isTransientProviderFailure` 分类（超时/非零退出+error/TRANSPORT 等）、`maxAttempts` 默认 3、退避 2s×attempt、重试前重置 workdir 与 `sessionState`，逐 run 记录 `infraRetries`/`providerError`，并加单测；重跑 12/12 PASS、本次实际 0 retries。**未区分瞬时网络错误会把基础设施故障误记为 harness 失败**——重试规则需预注册、逐 run 计数并在报告中披露。
- **汇总与门禁**：`scripts/m4-stage3-report.mjs` 产出 `evals/benchmarks/m4/stage3-summary.json`（7 类：4 个 real-AB `code-repair`、`cross-session-memory`、`parallel-conflict`、`restart-resume`；`long-context/compaction` mock、`security-policy` 确定性夹具、`memory-embedding` smoke）；verdict：no-gap = `code-repair`、`parallel-conflict`、`restart-resume`；gap = `cross-session-memory`（Cairnline 3/3 vs vanilla 0/3，gap 仅来自成功率）；cairnline-only = `security-policy`。
- **基线重冻结**：`evals/baselines/m4-baseline.json` 于 2026-12-25T13:34:18.969Z 从 `evals/benchmarks/m4/stage3-summary.json` 重冻结（commit `64b091500c2c6d6a29f1993644da9ccc21b1dcda`，`dirty: true`，7 categories，4 real-AB，minRuns 3，thresholds 五项均 1.5 含 `maxCostRatio`/`maxTokensOutRatio`，metrics.samples 12 / taskSuccessRate 1 / falseCompletionRate 0）。gate 对 `stage3-summary.json` PASS；deterministic-only gate 对 `stage2-summary.json` PASS；同源重冻下 current 与 baseline 相同、比值恒为 1，只是门禁自检，不是独立「无回归」证据；`evals/benchmarks/m4/trend.json` 当时 3 条（2026-12-21 的 FAIL→PASS 两条 + 2026-12-25T13:41:33.284Z PASS；deterministic-only 未记录）。`costMicros` 仍是 PriceTable 估算，provider 账单对账未做；样本仍小（3 repeats，单模型单日），无统计显著性声明。
- **第二轮并行升级更新（同日更晚）**：基线已于 2026-12-25T14:18:45.145Z 从 `evals/benchmarks/m4/stage4-summary.json` 再次重冻结（commit `64b0915…`，`dirty: true`，7 categories、6 个 real-AB：`code-repair`、`cross-session-memory`、`parallel-conflict`、`restart-resume`、`long-context/compaction`、`security-policy`，thresholds 五项均 1.5，metrics.samples 25 / taskSuccessRate 0.9167 / falseCompletionRate 0，unmeasured 更新）；gate 对 `stage4-summary.json` PASS（同源自检，比值=1）；`trend.json` 当时 4 条（2026-12-21 FAIL→PASS 两条 + 13:41:33.284Z PASS + 14:18:51.407Z PASS stage-4 自检）。stage-4 安全/长上下文真实 A/B 与 shell SSRF 守卫见 ADR-0086/0087/0091。
- **第三轮更新（2026-12-25 深夜）**：本 ADR 的比率口径已修正为 **per-run 均值比**：`costRatio=(cur.totalCostMicros/cur.runs)/(base.totalCostMicros/base.runs)`、`tokensOutRatio` 同理（原用总计数在 runs 不同时误报回归）；`checked` 增加 `costPerRunCurrent/costPerRunBaseline/tokensOutPerRunCurrent/tokensOutPerRunBaseline`，并新增单测。fresh stage2（5 repeats）对旧基线独立 gate **PASS**（trend 14:45:58.651Z，独立证据）；v2 security 对含 v0 指标的旧基线 **FAIL**（costRatio=4.494x、tokensOutRatio=5.761x、durationRatio=2.693x；15:07:22.723Z）；freeze `minRuns` bug 误报 insufficient runs（15:07:23.426Z，已修 `minRuns = min(各 real-AB cairnline.runs) = 3`）。最新基线 **2026-12-25T15:07:31.634Z** 从 `stage4-summary.json` 重冻结（commit `64b0915…`，`dirty: true`，7 类 6 real-AB，minRuns 3，五阈值 1.5，**samples 29 / taskSuccessRate 0.9667 / falseCompletionRate 0**，unmeasured 更新）；重冻后自检 PASS（15:07:32.031Z）。**`trend.json` 现有 8 条**：2026-12-21 FAIL→PASS 两条 + 13:41:33.284Z PASS（stage3 自检）+ 14:18:51.407Z PASS（stage4 v0 自检）+ 14:45:58.651Z PASS（fresh stage2 独立回归）+ 15:07:22.723Z FAIL（v2 security 真实成本/延迟回归）+ 15:07:23.426Z FAIL（freeze bug，已修）+ 15:07:32.031Z PASS（重冻自检）；deterministic-only 未写入 trend。ADR-0092 敏感文件守卫见其 ADR。
