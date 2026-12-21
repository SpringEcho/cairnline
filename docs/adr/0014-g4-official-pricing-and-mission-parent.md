# ADR-0014：G4 官方价目表、G3 正式成本报告与 mission 父账户

> [English](0014-g4-official-pricing-and-mission-parent.en.md) | 中文

- 状态：Accepted
- 日期：2026-12-20
- 里程碑：M2（ADR-0010 门禁 G3 成本项 / G4）

## 一、官方 DeepSeek 价目表（G4a）

价格来源：[DeepSeek API Docs · 模型 & 价格](https://api-docs.deepseek.com/zh-cn/quick_start/pricing)（2026-12-20 读取）。官方以人民币元/百万 token 计价，并按北京时间峰谷与缓存命中/未命中区分：

| 模型 | 时段 | 缓存命中输入 ¥/M | 缓存未命中输入 ¥/M | 输出 ¥/M |
|---|---|---:|---:|---:|
| deepseek-flash | 高峰 | 0.04 | 2 | 8 |
| deepseek-flash | 空闲 | 0.02 | 1 | 4 |
| deepseek-v4-pro | 高峰 | 0.30 | 9.0 | 27.0 |
| deepseek-v4-pro | 空闲 | 0.15 | 4.5 | 13.5 |

- 高峰：北京时间周一至周五 09:00–12:00、14:00–18:00，排除中国法定节假日；其余时间（含周末及法定节假日全天）为空闲时段。
- **决定**：
  1. `PriceTable` 支持旧的扁平价格（按每百万 token，默认 USD，兼容既有测试/自定义）与新的 `peak`/`offPeak` 定时价格；`priceUsage(route, usage, { at })` 按 `at`（默认当前时间）选择时段；`estimateCost(..., { at })` 用所选时段的**缓存未命中输入价 + 输出价**估算预留。
  2. `src/config.js` 默认价目表内置 `deepseek-official/deepseek-flash` 与 `deepseek-official/deepseek-v4-pro` 的官方 CNY 价格，`budget.pricing` 记录 `currency: CNY`、`effectiveFrom: 2026-12-20`、来源 URL、`timezone: Asia/Shanghai`。**中国法定节假日不硬编码**，通过 `budget.pricing.holidays`（YYYY-MM-DD 列表）由使用者更新；周末与时段规则已内建。
  3. `costMicros` 的含义随价目表币种：默认官方表下为 **micro-CNY**（1 CNY = 1,000,000 micro-CNY），`cairnline_budget` 的金额行会显示当前币种。旧的自定义 USD 扁平价目表仍按 micro-USD 工作，但一个账本内应保持同一币种。
  4. 结算时 `BudgetLedger.usageBuckets` 以 `this.now()` 的时刻选择时段，按实际 cache-miss/cache-hit/output token 计价；历史账本不重算。
- **G3 正式成本报告**（`scripts/cost-report.mjs` → `evals/reports/g3-cost.{json,md}`）：以 `g3-real-ab.json` 的正式两夹具 token 总量计算；报告生成时间 2026-12-20 是周日，选择 **offPeak**：
  - longContext vanilla ¥0.566129、Cairnline ¥0.566139；
  - mcpCatalog vanilla ¥0.003598、Cairnline ¥0.003172；
  - 正式运行合计 **¥1.139038 CNY**（vanilla ¥0.569727，Cairnline ¥0.569311）。不包含前期试跑；这是按捕获 usage 的官方刊例价计算，实际账单可能有折扣/税费。
  - 解读：长会话成本几乎相同（Cairnline 输出稍多 25 token，抵消了一点输入节省）；大 MCP 场景成本明显更低（约 −12%）。

## 二、mission 父账户（G4b）

- 目标：`mission:<id>:total` 成为执行、评估、aux 的统一父信封，沿用 `BudgetLedger` 现有祖先链检查与子树上卷，不另起账本。
- **决定**：
  1. 新增 `src/budget/mission.js`：`missionAccountId(id)` → `mission:<id>:total`；`openMissionAccount(ledger, id, {limits})`（不传 limits 时默认 **不限额**，只有显式 limits 才形成 mission 硬上限）；`openMissionChild(..., role, childId)` 直接挂执行/评估子账户；`openSessionUnderMission(...)` 将会话账户挂到 mission total，其 `:aux` 子账户自然经会话上卷到 mission。
  2. 插件 `llm/stream` 接受 `options.missionId`（M2 Mission Runtime 的接入口）：首次遇到时确保 `mission:<id>:total` 存在，并把 `session:<id>` 的 `parentId` 设为该 mission total；`auto-review` 等 aux 仍挂在会话下。没有 `missionId` 的旧调用完全保持原行为。
  3. `cairnline_budget` 在会话父账户是 mission 时额外显示 `missionAccount=...`、mission 汇总 token/cost/压力。
  4. 强制语义沿用全局 `budget.mode`：默认 `advisory` 只记账不拦；`enforce` 时 mission total 的显式 limits 会在祖先链检查中拒绝超额预留（scopeAccountId 指向 mission）。Mission Runtime 尚未实现，因此目前是账本 + 插件 seam + 测试，不是运行时任务引擎的完整接入。
- **wallMs 的明确语义**：`wallMs` 继续是**仅展示**指标，不进入 `RESERVABLE_BUCKETS`，不会因时间流逝在账本预留处硬拦截；窗口从账户创建（`wallStartAt`）起计算。mission 级的真正墙钟截止/超时由未来 Mission Runtime 的调度器负责；账本硬桶仍只有 `tokensIn` / `tokensOut` / `costMicros` / `toolCalls`（cost 由价目表驱动）。
- 测试（46/46）：官方峰谷时段边界（09:00/12:00/14:00/18:00、周末、节假日配置、v4-pro）、扁平价格兼容、mission 执行+评估子账户上卷与跨子账户超额拒绝、会话下 aux 子账户上卷到 mission 拒绝、插件 `missionId` 开户关系与 budget 工具摘要。

## 三、门禁状态

- **G4a 成本账**：真实官方价目表 + G3 货币成本报告已完成。
- **G4b mission 父账户**：账本 API、插件 `missionId` seam、汇总/测试已完成；正式 G4 关闭仍待 Mission Runtime 实际创建执行/评估账户并传入 `missionId`。
- **G3**：货币成本项已补（上表）；仍缺崩溃恢复率与专门安全拒绝用例，G3 正式关闭待补。
- **wallMs**：口径明确为展示型、非硬拦截（见上）。
