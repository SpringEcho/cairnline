# ADR-0023：Mission 执行/评估角色子账户预算保护（opt-in）

> [English](0023-mission-role-budget-subaccounts.en.md) | 中文

- 状态：Accepted
- 日期：2026-12-20
- 里程碑：M2 主体第八片（补齐 ADR-0005 的评估预算分离）

## 背景

ADR-0005 要求 mission 总预算内为执行（默认 85%）与评估（默认 15%）设保护性子账户，评估预算不能被执行方挪用；此前 ADR-0014/0015 只实现 mission total 父账户与会话/aux 上卷，所有会话直接挂在 mission total 下，执行与评估共享同一额度。本 ADR 在保持既有默认行为不变的前提下，增加 opt-in 的角色子账户。

## 决定与实现

### 1. 配置（opt-in）

- `budget.roleBudgets = { enabled: false, executionShare: 0.85, evaluationShare: 0.15 }`（`src/config.js` 默认 **disabled**，避免破坏既有测试/部署行为）。
- 插件 `apply` 把 `enabled/executionShare/evaluationShare` 传给 `MissionBudgetCoordinator`。
- 仅当 `enabled: true` 且 mission 明确给出 `limits` 时，子账户才被赋予拆分后的限额；mission total 仍为父信封与最终上界。

### 2. 角色子账户（`src/runtime/mission-budget.js`）

- `createMission(missionId, {limits})` 在 `roleBudgets` 启用时：
  - 用 `splitLimits(limits, {execution: executionShare, evaluation: evaluationShare})` 拆分（与 ADR-0005 现有 `splitLimits` 一致：execution 向下取整，evaluation 取剩余）；
  - 创建/更新 `mission:<id>:execution` 与 `mission:<id>:evaluation`，`parentId = mission:<id>:total`，限额分别为拆分后的 execution/evaluation；
  - 持久化到 `missions.json` 的 `roleBudgets:true` 与 `roleAccounts:{execution,evaluation}`；重新加载 coordinator 即使未再传 roleBudgets，也按记录继续按角色绑定会话。
- `bindSession(missionId, sessionId, {role})`：role 为 `execution` 或 `evaluation` 且 mission 启用了角色子账户时，`session:<id>` 的父账户为对应角色子账户；其他 role 或未启用时仍直接挂 mission total（兼容旧行为）。
- 角色子账户继承 mission total 上限：任意请求沿祖先链检查，所以 execution 用满自己的 85% 也无法挪用 evaluation 的 15%，两者合计仍受 mission total 限制。
- `MissionBudgetCoordinator.createMission` 返回值新增 `roleAccounts`（未启用时为 null）。

### 3. Runtime / 插件接线

- `MissionRuntime.createMission({id,goal,limits})`：把 `limits` 传给 coordinator（之前不传），使 workflow `create` 带 limits 时能正确建立角色子账户。
- `MissionRuntime.recordEvaluation(..., evaluatorSessionId)`：在写 task.verifying/evaluation.recorded 前，若传了 `evaluatorSessionId` 且存在 budgetCoordinator，则 `bindRoleSession(mission.id, evaluatorSessionId, 'evaluation')`。
- `MissionRuntime.bindRoleSession(missionId, sessionId, role='evaluation')`：显式绑定 session 到角色。
- `DshSubagentEvaluator`：在 `startActivation` 后若调用方传入 `runtime` 与 `missionId`，自动把 `activation.childId` 通过 `runtime.bindRoleSession(..., 'evaluation')` 绑定；worker adapter 仍绑定 execution attempt。
- `cairnline_workflow`：`create` 接受 `limits`；`evaluate` 接受可选 `evaluatorSessionId` 并传给 `recordEvaluation`。

### 4. 强制语义与兼容性

- 角色子账户的限额与其他账本限额一样，**仅在调用方以 enforce 模式预留时拦截**；插件默认 `budget.mode: advisory` 仍只记账不拦。要让角色边界真正硬停，需要 `budget.mode: enforce` 且 mission 明确 limits。
- 默认 `roleBudgets.enabled=false`：未开启时不会创建执行/评估子账户，session 仍直接挂 `mission:<id>:total`，既有测试与 live 行为不变（已有绑定测试全部通过）。

## 证据

- `tests/mission-role-budgets.test.js`（3/3）：
  1. 850/170 与 150/30 拆分、execution 超 851 被自己的子账户拒绝、execution 用满 850 后 evaluation 仍有完整 150、mission total 合计 1000 且耗尽后拒绝；
  2. 默认 disabled 不创建子账户；启用记录持久化，重载 coordinator 后 evaluation session 仍绑定 evaluation 子账户；
  3. MissionRuntime 传 limits、claim worker session 挂 execution、`recordEvaluation` 的 `evaluatorSessionId` 挂 evaluation、任务完成。
- `evals/suites/m2-role-budgets.mjs` → `evals/reports/m2-role-budgets.{json,md}`（4/4，含 FakeCtx 插件用例：workflow create limits → ledger 中 execution 850/170、evaluation 150/30、claim session 父账户 execution）。
- 全仓库测试 **79/79**（原 76 + 本 ADR 3）；其它 eval 套件保持通过。

## 明确未实现 / 后续

- 评估预算耗尽时自动把 mission 置 `blocked(evaluator-budget-exhausted)` 的调度器动作尚未实现（目前由账本预留拒绝 + 调用方处理）；角色子账户的 `wallMs` 仍仅展示；
- 评估器权限隔离/只读能力约束、workflow 工具授权策略、artifact 引用钉住/自动 GC、后台自动调度、并行 DAG、合并队列、HITL、真实 DSH 宿主 + 实 provider 端到端仍属后续。
