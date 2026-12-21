# ADR-0011：预算默认改为 advisory（只记账不硬拦），硬上限 opt-in

> [English](0011-budget-advisory-by-default.en.md) | 中文

- 状态：Accepted
- 日期：2026-12-20
- 修订范围：修订 ADR-0009 第 3 条的默认执行方式（默认不再在 `llm/stream` 硬拦截）。ADR-0009 的父子账户上卷、历史 `:aux` 推断、人工恢复与默认限额数值仍保留；在 `budget.mode: enforce` 下完整生效。

## 背景

- 2026-12-20 的 live 事故中，5M 硬上限在长会话（每次约 47 万输入 token + auto-review 约 16–17 万）上 7 步即触顶，且工具层也拒绝调用，导致会话无法自救。
- 事故修复与 ADR-0009 将默认限额提高到 100M/2M 并上卷子账户，但开发 Cairnline 的这个长会话在 10 小时后仍已用 58,762,433 / 100,000,000（58.8%）。对“持续开发同一 harness”的会话而言，任何固定 token 硬上限迟早会再次成为阻碍；限额防的是异常失控，不应干扰正常的长任务与开发。
- 结论：**账本、软阈值和人工恢复是刚需；硬上限是可选保险丝，不应默认强制。**

## 决定

1. **新增 `budget.mode`**：`'advisory'`（默认）或 `'enforce'`。
   - `advisory`：每次 `llm/stream` 仍然 `reserve` → `settle/release`，事件完整落 JSONL；`status()` 照常计算 limits/remaining/pressure/hardExceeded 作为参考，但 `reserve()` 不因限额拒绝，不产生预算型 `reserve_denied`，模型流不会因预算抛 `CAIRNLINE_BUDGET_EXHAUSTED`。工具调用一如既往不被预算拦截。
   - `enforce`：显式选择启用硬上限；沿用 ADR-0009 的父子账户子树上卷与 `llm/stream` 预留拦截；超限错误提示用 `scripts/budget-admin.mjs` 人工调限后重载。
2. **不重写历史账本**：已有会话账户里存储的限额（如旧会话的 100M/2M）保持不变；切到 advisory 只改变是否拦截；`cairnline_budget` 输出增加 `mode=` 行，advisory 明确标注 `limits shown for information only; not enforced`。若后来改为 `enforce`，按账本中已存储的限额上卷执行。
3. **默认适合自用/开发**：bundle 默认 `mode: advisory`；需要强预算护栏的部署在 profile 的 `cairnline` 配置里显式写 `budget: { mode: enforce }`。
4. **M2 的 mission 预算仍成立**：将来用户显式给 mission/task 预算时，可按任务启用强制停止；默认会话级硬上限不回归。软阈值提醒、账本、成本/时长语义仍按 ADR-0009/0010 处理。
5. 该变更不改变 G1–G8 目标与 ADR-0010 四项门禁。

## 后果

- 正面：开发/长会话不会因预算被锁；账本与成本可见性不丢；需要硬上限的部署仍可一键 opt-in。
- 代价：默认配置下，异常失控的 LLM 循环不会被 Cairnline 自动拦截（只能靠用户/外部预算/中断）；因此账本与软阈值提醒更重要，公开/多人部署应显式 `mode: enforce` 或等 M2 mission 级预算。
- 实现：`src/config.js` 默认 `budget.mode = 'advisory'`；`BudgetLedger.reserve(..., { enforce: false })` 跳过限额检查但仍记录预留；`src/index.js` 的 `llm/stream` 传入 `enforce: mode === 'enforce'`；测试覆盖默认 advisory 不拦截且记账、显式 enforce 仍拦截。
