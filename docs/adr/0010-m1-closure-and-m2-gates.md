# ADR-0010：M1 收口为 M1.1 可用版；剩余退出项转为 M2 门禁

> [English](0010-m1-closure-and-m2-gates.en.md) | 中文

- 状态：Accepted
- 日期：2026-12-20
- 取代范围：仅取代 `docs/DESIGN.md` §14 中原 M1 的退出标准表述（及与其冲突的“M1 已完成”口径）；不取代 ADR-0009 的预算上卷语义，也不降低 G1–G8 的长期目标。

## 背景

`0.1.0-alpha.0` / `0.1.1-alpha.0` 已交付可安装的 DSH bundle，并在 2026-12-20 的 live 事故修复后通过本地 39 项测试、11 项确定性夹具与 GitHub Actions 双平台 CI。但严格对照 M0 冻结的 M1 退出标准，仍有四项没有达标证据：

1. **技能目录渐进披露**：目前只有 `src/context/skills.js` 的库函数，未接入 DSH 内置技能目录；DSH 0.3.0-rc.2 没有现成的替换 seam。
2. **精确 token 计量**：内置的是 CJK 感知估算器 + 可插拔适配器；默认没有精确 tokenizer，也未测过受支持路由 ≤3% 误差。
3. **真实 A/B 基线**：现有 11 个 eval 夹具的 baseline 是朴素行为对照，不是 vanilla DSH 与 Cairnline 的真实轨迹对照；headless mock 的 27→22 工具、5583→4360 估算 token 只是窄验证。
4. **成本账**：`costMicros` 默认无价目表恒为 0；尚未产出“同一任务”的货币成本报告。

继续把 M1 挂着不结项，会让一个已经可用、事故根因已修的 alpha 版本无法对外清晰命名，也会让 M2 的 Mission Runtime 被旧口径无限拖住。按路线 2，正式重划边界而不是假装完成。

## 决定

### 1. M1 正式收口为 “M1.1 usable（`0.1.1-alpha.0`）”

M1 的完成口径改为“可安装且可用的 M1.1 子集”，验收以现有证据为准：

- 可安装 bundle（单包 `@cairnline/bundle`），live `web` profile 已验证启用并在修复后重启存活；
- JSONL 事件日志真源 + SQLite 投影；预算 `reserve/settle/release`、会话总额父账户 + aux 子账户上卷（ADR-0009）、人工恢复 CLI `scripts/budget-admin.mjs`；
- CJK 感知 token 估算 + tokenizer 适配器接口 + 用量校准记录（明确不宣称“精确”）；
- 工具渐进披露：fail-open deny-list（host ∪ agent 作用域、`tools/change` 刷新）、`cairnline_tool_search` / `cairnline_tool_activate`；技能目录仅库函数；
- 声明式策略规则、scoped 审批记忆/grant（TTL、次数、撤销、deny 不可绕过）、SSRF 守卫（入口 URL 静态检查 + 可选 DNS；重定向跳不复检）；
- 11 个确定性回归夹具（不是 vanilla DSH A/B 基准）、39 个单元/集成测试、GitHub Actions 双平台 CI 绿；
- 文档如实标注范围（DESIGN §19、DETAIL、README、ROADMAP、CHANGELOG）。

状态写法：**M1 closed as M1.1 usable（部分范围），不宣称 G1–G8 达成**。`0.1.1-alpha.0` 仍是 alpha 预发布；版本号不因本 ADR 变更。

### 2. 未完成的 M1 原退出项转为 M2 的强制门禁

以下四项不再算 M1 欠账，而是 **M2 的进入/退出条件**；未满足前，M2 不能结项，也不得公开宣称 G2/G5/G7 达成：

| 门禁 | 要求 | 验收证据 |
|---|---|---|
| **G1 技能目录渐进披露** | 把紧凑目录 + 按需加载接到 DSH 真实技能路径（替换内置 skill 工具/provider 或提供上游可接受的 seam 适配）；目录正文不再全量常驻 | 固定 skill 集（含中英长描述）在 vanilla DSH 与 Cairnline 下的常驻目录 token 实测下降；按需加载 top-k 正确；若上游无 seam，须记录采用的替代方案与新 ADR |
| **G2 精确 token 计量** | 至少一条受支持路由接入真实 tokenizer 适配器；对中英混合 + JSON schema + 工具定义样张与 provider usage 对比 | 记录平均绝对误差/最大误差；目标保持 G5 的 ≤3%（若实测证明该目标对所选路由不可达，须以新 ADR 重定目标，而不是静默放宽） |
| **G3 真实 A/B 基线** | 固定夹具集在 vanilla DSH 与 Cairnline 上真实运行对照；至少包含一条 ≥40 万输入 token 的长会话（含 `auto-review`）与一个大 MCP 工具目录场景 | 可复现报告：完成率、假完成率、恢复率、人工干预、成本、上下文 token、工具 schema 常驻量、安全拒绝；本 ADR 的 27→22 / 5583→4360 窄验证不得替代该报告 |
| **G4 成本账与预算语义** | 配置至少一条真实路由价目表并产出同一任务的货币成本；Mission Runtime 引入显式 `mission:<id>:total` 父账户覆盖执行/评估/aux；明确 `wallMs` 是否硬拦截及窗口语义 | 账本事件可导出任务成本报告；父账户上卷覆盖所有子账户；费用/时长不再默认“名义值”而不说明 |

### 3. M2 的顺序

1. 先完成上表四项门禁基线（可并行）；
2. 再做 Mission Runtime（持久化、评估器、崩溃恢复、结构化 compaction 后端）；
3. 再做 M2 计划内的 durable workflow / worktree 等（仍按 DESIGN 原路线图）。

### 4. 过程与安全约束（来自 2026-12-20 事故）

- 任何影响 live 运行插件的代码修改必须先通过外部暂存副本验证，不得用未测试代码直接改写 live 依赖路径；
- 工具披露保持 fail-open（未知工具不隐藏），禁止再用不完整目录构造 allow-list；
- 预算硬拦截只放在真实花费发生的 seam（`llm/stream`），工具调用保持可用；恢复必须可由人经 `budget-admin.mjs` 完成；不得默认把主对话与辅助调用的独立信封当成两个互不汇总的总额；
- 真实长会话 + `auto-review` 回归必须作为 M2 门禁 G3 的一部分，而不是只做短会话 smoke。

## 后果

- **正面**：M1 可以诚实结项为 `M1.1 usable`；版本可对外发布 alpha；M2 开局有明确、可验证的欠账清单；不再用“M1 完成”掩盖缺失证据。
- **代价**：对外不能称“M1 按原标准全部完成”；`0.1.1-alpha.0` 仍带 alpha 风险；技能目录替换可能受上游 seam 缺失影响，需在 M2 明确设计或改上游。
- **不改变**：G1–G8 长期目标、ADR-0001..0009 的其他决定（尤其非 fork、MIT、M3 容器必选、评估器默认分离、JSONL 真源）。
