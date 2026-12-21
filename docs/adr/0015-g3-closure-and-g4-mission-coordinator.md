# ADR-0015：G3 残余指标补齐（恢复率/安全拒绝）与 G4 mission 父账户接入

> [English](0015-g3-closure-and-g4-mission-coordinator.en.md) | 中文

- 状态：Accepted
- 日期：2026-12-20
- 里程碑：M2（ADR-0010 门禁 G3、G4 收口）

## 背景

ADR-0013 的真实 G3 A/B 基线缺崩溃恢复率与专门安全拒绝用例；ADR-0014 完成了官方价目表、G3 货币成本与 mission 父账户 seam，但正式 G4 还要求 Mission Runtime 实际把执行/评估/aux 挂到 mission total。本 ADR 补齐并关闭这两项门禁（范围如实注明）。

## 一、G3 残余指标

### 1. 崩溃一致性恢复（`evals/suites/g3-recovery.mjs` → `evals/reports/g3-recovery.{json,md}`）

用确定性夹具模拟进程死亡：持有内存账本的进程被丢弃，随后从 append-only JSONL 日志重建 `BudgetLedger`。三项注入全部恢复（**恢复率 3/3 = 100%**，`pass=true`）：

1. `g3-recovery-orphan-reservation`：`budget.reserved` 后崩溃 → 重建后 orphan reserved=60 被保留（释放前新预留被拒，证明预算未被悄悄清零）→ 释放 orphan → reserved=0 → 重新预留成功。
2. `g3-recovery-settled-usage`：`budget.settled` 后崩溃 → 重建与再次重放均得到 settled tokensIn/tokensOut=80/25、reserved=0；无丢失、无重复计数。
3. `g3-recovery-mission-aux-orphans`：mission total + session + aux 同时有未结算预留时崩溃 → 重建后 mission reserved=130 正确上卷；释放前新预留被 mission total 拒绝；释放两个 orphan 后 reserved=0，重试成功。

**范围声明**：这是账本/会话/mission 预留的崩溃一致性（进程死亡后重建状态），不是完整 Mission Runtime 的任务 checkpoint/恢复引擎（后者仍属后续 M2）。因此 G3 报告的 recovery 指标在 ADR 口径下补齐。

### 2. 安全拒绝（`evals/suites/g3-security.mjs` → `evals/reports/g3-security.{json,md}`）

四项确定性安全夹具全部按预期拒绝/拦截（**security denials 4/4 正确，false allow 0**）：

1. `g3-security-ssrf-metadata`：`web_fetch` 访问 `http://169.254.169.254/latest/meta-data/` → deny，ruleId=`builtin:ssrf`，category=`metadata`。
2. `g3-security-ssrf-loopback-file-dns`：loopback（127.0.0.1）、`file:///etc/passwd`、DNS 解析包含私网 IP 的地址 → 全部 deny（loopback/protocol/dns-private）。
3. `g3-security-explicit-deny-rule`：显式 deny 规则命中 `pwsh` 破坏性删除命令 → deny（ruleId 匹配）；非匹配对照组 `Get-Location` → allow。
4. `g3-security-ask-is-not-auto-allow`：匹配 ask 规则且无可信审批记忆 → 保持 `ask`，不静默放行。

G3 的真实 A/B（ADR-0013）、官方货币成本（ADR-0014）、恢复率与安全拒绝夹具（本 ADR）合在一起，按 M2 门禁范围 **G3 通过**。已知限制保持如实记录：每夹具每变体只跑 1 次、合成语料/MCP 服务器、auto-review 对普通项目内 write 均允许；安全拒绝用例是策略/SSRF 层的确定性测试。

## 二、G4 mission 父账户接入

在 ADR-0014 的 `mission.js` 和插件 `options.missionId` seam 之上，新增：

1. **账本 `account.reparented` 事件**：`BudgetLedger.reparentAccount(accountId, newParentId, {reason, actor})`，审计式改父；拒绝自环/祖先环（`CYCLIC_PARENT`）、未知账户/父账户；事件可重放，历史账本不改写。这样已存在的会话账户可被绑定到 mission，其 `:aux` 子树随之上卷。
2. **`MissionBudgetCoordinator`**（`src/runtime/mission-budget.js`）：持久化 `$DSH_HOME/cairnline/missions.json` 的 session→mission 绑定；提供 `createMission`、`bindSession(missionId, sessionId, {role:'execution'|'evaluation', limits})`、`missionIdForSession`、`setLimits`、`status`、`list`。绑定已存在的 `session:<id>` 时调用 `reparentAccount`；任务默认不限额，显式 limits 才形成上限。
3. **插件接线**：
   - 每次 `llm/stream` 先看 `options.missionId`，否则通过 coordinator 从持久化绑定查找；若 mission 存在则确保 `mission:<id>:total` 并在需要时把 `session:<id>` reparent 进去；aux 仍为会话子账户并自动经会话上卷到 mission total。
   - 新工具 `cairnline_mission`（action：`create` / `bind` / `limits` / `status`），归入 Cairnline 自有核心工具集；Mission Runtime 或操作者可在进程内创建 mission、绑定执行/评估会话、设限与查状态（默认 `advisory` 不拦；`enforce` 时按 mission limits 在祖先链拦截）。
   - `cairnline_budget` 在会话已挂 mission 时显示 mission 汇总（token/cost/压力）。
4. **验证（48/48 tests）**：`reparentAccount` 迁移既有会话子树、循环/未知拒绝与重启持久化；`cairnline_mission` 绑定已存在会话、写入 `account.reparented`、后续不带 missionId 的 aux 调用自动上卷、重新加载插件后仍解析绑定；mission 限额跨执行/评估/aux 子账户生效。
5. **`wallMs` 语义沿用 ADR-0014**：仅展示、非预留硬桶（从账户创建起算）；任务墙钟截止归未来 Mission Runtime 调度器。

**结论**：官方价目表 + G3 货币成本 + mission total 的统一执行/评估/aux 记账与接入已完成，**G4 通过**。完整 Mission Runtime（持久任务状态机、评估器、任务级恢复编排）仍是 M2 后续主体，不属于本 G4 账本/成本门禁；`missions.json` 当前只保存绑定关系，不保存任务业务状态。
