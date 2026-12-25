# ADR-0083：默认工具面减负（新增 `lean` 默认档）

> 中文

- 状态：Accepted
- 日期：2026-12-25
- 里程碑：M4

## 背景

真实 A/B（`evals/reports/m4-real-task-ab.json`，5 个小文件任务 × 3 repeats × 2 variants，双方 15/15）显示：Cairnline 平均耗时 10797ms vs vanilla 8899ms（+21.3%）、估算成本 +20.8%、输出 token 2590→3989（+54.0%），输入 token 反而略低（13837→13769，−0.5%）。确定性 mock A/B（`evals/reports/ab-mock.json`）记录的是常驻工具 24→29、schema token 5318→5456（+138，+2.6%），skill catalog 1150→396（−65.6%）。

归因报告（`evals/benchmarks/m4/stage1-overhead-attribution.md`）的结论：

- 真实 JSON 没有工具名/逐请求 trace，只能证实输出与耗时增量高度集中在 multi-file-create（占输出增量 67.0%、耗时增量 48.9%、成本增量 79.0%），且每请求输出 token 也从 58.9 升到 84.9；无法证明是某个 `cairnline_*` 工具或 schema 导致。+54% 输出不是工具 schema 能解释的，n=3/任务下也不稳健。
- 但在默认配置下，Cairnline 确实往每个请求里多塞了常驻工具定义；这部分是**固定提示开销**，可以在不牺牲记忆能力的前提下减掉。
- 记录中的 29 工具/5456 token 对应「全部 10 个自有工具常驻」的旧口径；当前代码在 `balanced` 下只注册 7 个自有工具（base 5 + memory + compact），`full` 才注册全部 10 个。需要把默认档再降一档，同时不改变显式 `minimal`/`balanced`/`full` 的语义。

约束：

1. 默认配置下 `cairnline_memory` 必须仍可被模型发现并调用——stage-2 的 cross-session-memory 是 Cairnline 唯一有真实 head-to-head 差距的能力（3/3 vs 0/3），不能因减负回退。
2. 用户显式设置 `preset: balanced` 或 `preset: full` 时，原有工具集合不能莫名变化。
3. 不新增依赖、不改 DSH 核心；只动插件自己的 preset 注册逻辑与配置默认值。

## 选项

- 选项 A：默认保持 `balanced`，只缩短常驻工具 description。
  - 优点：零语义变化。
  - 缺点：节省只有几十 token 量级；`cairnline_compact` 等与短任务无关的工具仍占常驻位；减负幅度有限。
- 选项 B：默认改 `minimal`，把 memory 注册为「可被 toolSearch 找到但默认不常驻」的自有工具。
  - 优点：最轻（5 个自有工具、mock 口径约 24 个常驻工具）。
  - 缺点：`DshToolExposure.attach()` 目前把全部 `CAIRNLINE_OWN_TOOLS` 加进 active 且 `apply()` 对自有工具豁免 deny；要隐藏自有工具必须改拦截语义，并依赖 DSH `restrict()` 对 host 范围注册的工具确实生效。若 toolSearch→toolActivate 路径在真实宿主上失效，默认配置将直接丢失记忆能力，风险与收益不匹配。
- 选项 C（采纳）：新增 `lean` 档并设为默认 = core 5 工具 + `cairnline_memory` 常驻；`compact` 及更重的 M4 工具只在显式更高档位注册。`balanced`/`full`/`minimal` 原义保留。
  - 优点：只改 `src/config.js` 的默认值与 preset 映射，不碰 DSH 拦截语义；memory 直接常驻，发现与调用路径与今天完全一致；常驻工具回到 24–26 区间。
  - 缺点：默认档不再带 `cairnline_compact`；需要 compact 的用户须显式设置 `preset: balanced`（或 `full`）。默认用户看不到 proposals/dashboard/isolation，这与之前 `balanced` 的行为一致。

## 决定

1. `src/config.js` 新增导出 `TOOL_PRESET_OPTIONAL` 与 `PRESET_NAMES`，preset 映射集中在一处：

| preset | 注册的自有工具 | mock 口径常驻工具数（含 19 个 core 内原生工具） | 自有工具 schema token | 预计总 schema token |
|---|---|---:|---:|---:|
| `minimal` | tool_search, tool_activate, budget, mission, workflow | 24 | 761 | 4850 |
| `lean`（**默认**） | minimal + memory | 25 | 969 | **5064（实测）** |
| `balanced`（显式，语义不变） | lean + compact | 26 | 1064 | 5153 |
| `full`（显式，语义不变） | balanced + proposals, dashboard, isolation | 29 | 1367 | 5456 |

   预计总 token 的算法：`5318 − (1367 − 138) + 自有工具 token`，其中 5318 为记录中 vanilla 的 schema token，1367 为 10 个自有工具按 `TokenEstimator.estimateTools` 的合计，138 为记录中 full 口径相对 vanilla 的差值；代入 full 得 5456，与已记录报告一致；代入 lean 得 5058。新的 headless mock A/B 已实测（`node scripts/ab-smoke.mjs --out evals/reports/ab-mock-after-overhead.json`，不覆盖历史报告）：Cairnline 25 个常驻工具 / **5064** schema token / skill catalog 396（vanilla 24 / 5318 / 1150），与线性估算差 6 token 来自 DSH request header 的实际工具序列化；以实测 5064 为准。
2. `defaultConfig().preset = 'lean'`；`normalizeConfig` 只接受 `minimal|lean|balanced|full`，未知值回退到 `lean`。用户显式写 `preset: balanced` 时仍注册 base 5 + memory + compact 共 7 个自有工具。
3. `lean` 下 `cairnline_memory` 保持**常驻**（不是仅可搜索），因为它是默认配置必须保留的能力；本 ADR 不引入「隐藏自有工具再激活」的新机制。toolSearch/toolActivate 对非 core 的 DSH 原生工具照旧工作。
4. 不改 `DEFAULT_CORE_TOOLS`、不改 `DshToolExposure` 的 deny/active 语义、不改 autoPilot 与 skill catalog 行为。
5. 测试：`tests/default-tool-surface.test.js` 覆盖默认档 preset 归一化、默认注册 6 个自有工具且 schema ≤1100、带 24 个原生工具的模拟宿主上常驻数落在 [24,26]、memory 常驻且可 remember/recall、toolSearch→toolActivate 仍能展开隐藏原生工具、显式各档语义；`tests/product-wiring.test.js` 的 preset 断言扩展为 `minimal < lean < balanced < full`。

边界与不做的事：

- 这是对**固定提示开销**的减负，不是对真实 A/B 输出 token +54% 的修复。输出侧增量需按归因报告的插桩建议拿到工具名/逐请求 token 后再定位，并在真实 API 上重测。
- 不改 `scripts/m4-*.mjs`、`evals/baselines`、`docs/m4-gates.md`、`README`、`package.json`。
- `docs/QUICKSTART.md` / `docs/QUICKSTART.zh.md` 仍写着「默认 balanced」，不在本次文件所有权内，需要在后续文档同步中改为 `lean` 并补 `lean` 行。

## 后果

正面：

- 默认档少注册 `cairnline_compact` 一个工具；相对记录中的 29 工具/5456 token 口径，实测常驻工具 −4、schema token −392（−7.2%，5456→5064），比 vanilla 的 5318 低 254（−4.8%）；相对改动前代码的 `balanced` 默认（26 工具/5153 token，按同一估算器推算，未单独实测）约再降 1 工具/−89 token。
- 记忆能力零回退：默认配置下 `cairnline_memory` 常驻、schema 与调用路径不变，stage-2 cross-session-memory 场景照常可用。
- 显式 `balanced`/`full`/`minimal` 语义不变；preset 映射集中导出，后续调面只需改 `TOOL_PRESET_OPTIONAL`。

负面与风险：

- 未显式配置 preset 的老用户会从 balanced 行为变为 lean 行为，默认不再有 `cairnline_compact`；这是有意的默认变更，需在 release note 中说明。
- mock 的常驻工具数依赖 DSH 基座提供的工具集合（本次为 24 个）；DSH 升级导致基座工具变化时，回归测试的模拟集合与真实数字都要复核。
- 本 ADR 不改变 `cairnline_workflow` 等 base 5 工具仍是常驻最大头（331 token）的事实；若后续要进一步压 schema，可再评估精简描述或启用自有工具渐进披露，但需要先证明 DSH `restrict()` 对自有工具生效。

## 真实复测注记（2026-12-25 晚）

- 取得 `DEEPSEEK_API_KEY` 后完成带 trace 插桩的真实 stage-1 复测（DeepSeek chat / `deepseek-flash`，DSH 0.3.0-rc.2，Node v26.15.0，凭据仅环境变量，`costMicros` 为 PriceTable 估算）。规范报告 `evals/reports/m4-real-task-ab.{json,md}`（5 任务 × 3 repeats/variant，30 runs）：vanilla 15/15、均 8216 ms（sd 1941）、tokensIn 13882 / tokensOut 2638、cost 30068；Cairnline 15/15、均 9085 ms（sd 2860）、tokensIn 13441 / tokensOut 2831、cost 30404。扩展报告 `evals/reports/m4-stage1-ab-extended.{json,md}`（6 repeats/variant，60 runs）：vanilla 30/30、均 8097 ms（sd 1637）、tokensIn 27642 / tokensOut 5278、cost 60444；Cairnline 30/30、均 8449 ms（sd 1140）、tokensIn 26173 / tokensOut 5795、cost 60257。
- 合并派生（45 runs/variant，简单相加/加权平均，**不是新测量**）：vanilla 均 8137 ms（sd 1723）、tokensIn 41524 / tokensOut 7916、cost 90512；Cairnline 均 8661 ms（sd 1884）、tokensIn 39614 / tokensOut 8626、cost 90661 → 耗时 1.06x、成本 1.00x、输出 token 1.09x、输入 token 0.95x；45/45 通过、假完成 0。旧 pilot 的 +21% 耗时 / +20.8% 成本 / +54% 输出 token 未以同等幅度重现；**减负后默认档的真实成本已与 vanilla 基本持平**。
- **未完全消除**：trace 显示合并 reasoning chars 8899 → 11018（+23.8%）、tool-call arg chars 8094 → 9491（+17.3%）、tool calls 95 → 90（−5.3%），即仍有少量输出/推理开销（reasoning chars 高约 24%），tool errors 两侧均为 0；n 仍小（3 或 6 repeats，单模型单日），无统计显著性。`lean` 的收益是固定提示面下降（mock：25 tools / 5064 schema tokens，比 vanilla 5318 低 254；旧记录 29/5456），不能据此宣称输出侧开销已全部消除。详见 `evals/benchmarks/m4/stage1-overhead-attribution.md` 第 8 节。
