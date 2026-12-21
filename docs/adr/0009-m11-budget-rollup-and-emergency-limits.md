# ADR-0009：M1.1 预算应急限额、aux 子账户上卷与口径校正

> [English](0009-m11-budget-rollup-and-emergency-limits.en.md) | 中文

- 状态：Accepted（默认执行方式由 ADR-0011 修订：默认 `budget.mode: advisory` 只记账不硬拦；`enforce` 时本 ADR 的硬上限与上卷完整生效）
- 日期：2026-12-20
- 里程碑：M1.1（`0.1.1-alpha.0`），约束 M2 的 Mission 预算实现

## 背景

2026-12-20 在 live `web` profile 启用 Cairnline 后，旧长会话在一次 turn 内被两层默认行为锁死（完整证据见 `docs/incidents/2026-12-20-cairnline-live-lockout-and-repair.md`）：

1. 渐进披露用不完整的宿主目录构造 allow-list，把工具面从 115 砍到 4；
2. 默认 `tokensIn = 5,000,000` 的单池预算，在每次请求约 47 万输入 token、且 `auto-review` 每个工具调用再消耗约 16–17 万 token 的会话上，只撑了 7 步；`tools/pre-execute` 的预算闸门又堵死了自救路径。

事故修复（`0.1.1-alpha.0`）把预算提到 `100M/2M`，并把辅助调用移到独立的 `<session>:aux` 账户。复核时发现这一版修复虽然止血，但**偏离了原设计的预算总额语义**：主账户与 aux 各自 100M，互不汇总，实际可花到 200M；同时对外仍称“精确 token 计量”和 M1 已完成，与设计 G2/G5/G7 不符。本 ADR 记录纠正后的语义。

## 决定

### 1. 应急默认限额保留，但作为会话总额

M1.1 默认会话（父）账户限额：

| 桶 | 默认值 | 是否硬拦截 |
|---|---|---|
| `tokensIn` | 100,000,000 | 是（`llm/stream` 预留时检查） |
| `tokensOut` | 2,000,000 | 是 |
| `costMicros` | 50,000,000 | 仅当配置了路由价目表才产生非零成本并被检查 |
| `toolCalls` | 5,000 | 通过预留周期间接生效（先扣后于下次预留检查） |
| `wallMs` | 24h | **M1.1 仅展示，不硬拦截**；M2 明确墙钟语义后再接线 |

这些数值是事故止血值，不是基于基线的调优结论；M2 必须在真实评测基线上重新评估并记录新 ADR。

### 2. 主账户为父账户，aux 为子账户并上卷

- `session:<id>` 是会话总额账户，也是对话调用的直接记账账户。
- 辅助调用（`auto-review`、`session-title` 等，`budget.auxiliaryPurposes`，默认 `['*']` 匹配所有非 `conversation` purpose）记入子账户 `session:<id>:aux`，`parentId` 指向 `session:<id>`。
- 子账户有独立子限额：默认 `auxiliaryShare = 0.2`（会话默认限额的 20%），可用 `auxiliaryLimit` 按桶覆盖。
- `BudgetLedger.reserve()` 检查请求账户及其所有祖先：祖先的已用额度按**整个子树**（自身 + 全部子孙）汇总。因此主 + aux 合计不得超过主账户总额；aux 自身也不得超过其子限额。
- `BudgetLedger.status()` 对父账户返回子树汇总（`settled`/`reserved`/`remaining`/`childAccountIds`），并用 `ownSettled`/`ownReserved` 暴露父账户自身直接开销。
- **历史账本不重写**：修复前已开的 `<session>:aux` 事件没有 `parentId`，账本在归约时按 `:aux` 后缀推断父账户，旧日志照样参与上卷；新一轮写入的 aux 账户显式记录 `parentId`。

### 3. 预算只在花费发生处拦截；恢复必须由人操作

- 工具层（`tools/pre-execute`）不再因预算拒绝工具调用，避免模型连读账本、写修复脚本的工具都没有。
- 硬拦截只发生在 `llm/stream` 的 `reserve()`：不足即抛出 `CAIRNLINE_BUDGET_EXHAUSTED`；该状态本身是持久的，不自动复活。
- 唯一的调整入口是人类 CLI `scripts/budget-admin.mjs`（追加 `budget.limit_changed` 事件并审计），且需先卸载插件或停止 DSH，再重载/重启使内存态重新归约。不向模型暴露自助提额工具。
- 修复既有账户不改写历史：用 `budget-admin.mjs` 追加限额事件；旧会话 `916cc06c` 的主账户已由 5M/1M 显式调到 100M/2M。

### 4. 口径校正（不夸大 M1 已交付范围）

- **token 计量**：内置的是 CJK 感知估算器（CJK 约 1 token/字，其余约 4 字符/token）+ 可插拔 tokenizer 适配器 + 用量校准记录；没有内置精确 tokenizer，也没有证明受支持路由误差 ≤ 3%。G5 的精确计量验收欠到 M2。
- **技能渐进披露**：仍为库级 helper，未替换 DSH 内置技能目录；M1 的“工具/技能渐进披露”只完成工具侧，技能接线欠到 M2。
- **评测基线**：现有 11 个确定性夹具的 baseline 列是朴素行为对照，不是 vanilla DSH 的真实 A/B 轨迹；G7 的真实基线欠到 M2。headless mock 的 27→22 工具 / 5583→4360 估算 token 只是一次窄验证，不能当总体基准。
- **发布状态**：M1 标记为“部分完成（alpha.0 + M1.1 加固）”，直至上述欠账有验收证据。

### 5. 对 M2 的约束

- M2 的 Mission 预算必须是显式父账户（如 `mission:<id>:total`），统一覆盖执行、评估、aux 等所有子账户；不允许再出现互不汇总的独立信封。
- 评估/执行/aux 子限额从 mission 总额派生或受其约束，调整任一限额不得绕过总额。
- 费用维度：要么接入真实价目表并在基线中给出货币成本，要么把 `costMicros` 明确标为未启用；时长维度需定义可续期的墙钟窗口后再硬拦截。

## 后果

- **正面**：主 + aux 合计重新受单一总额封顶；aux 仍有独立子限额防止评审吃掉整池；旧账本兼容；工具不会因预算被同时锁死；文档与真实能力一致。
- **代价/局限**：预算仍按会话（`shared` 用于无会话调用），不是 mission；M1.1 的 `costMicros`（默认无价目表）与 `wallMs` 不构成真实硬上限；`auxiliaryShare`/应急限额是经验值。
- **未解决**：上下文本身仍按 47 万+ token 重发；真正的成本降低要等 M2 的上下文编译器、结构化 compaction 与评测基线，不能用提额代替。
