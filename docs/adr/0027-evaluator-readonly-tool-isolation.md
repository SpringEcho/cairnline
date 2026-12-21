# ADR-0027：评估器只读工具隔离（role-based deny set + 动态刷新）

> [English](0027-evaluator-readonly-tool-isolation.en.md) | 中文

- 状态：Accepted
- 日期：2026-12-20
- 里程碑：M2 主体第十二片（承接 ADR-0026）

## 背景

ADR-0026 限制了 `cairnline_workflow` 的 action，但 evaluation 绑定的会话仍可调用 `write`/`pwsh`/`cua_run_code` 等其它可见工具，能改动工作区或执行副作用；同时 operator 绑定为 evaluation 后，工具限制需要即时生效，不能等下次 `tools/change`。

## 实现

### 1. 配置

`mission.authorization` 新增 `evaluationDeniedTools`，默认：
`['write','edit','apply_patch','pwsh','bash','cua_run_code','cairnline_mission']`
- 仅在 `mission.authorization.enabled: true` 时生效；
- 可自定义替换；显式 `[]` 表示不拒绝任何工具（仍保留 workflow action ACL）。

### 2. 角色 deny 解析（`src/mission/workflow-authorization.js`）

- `DEFAULT_EVALUATOR_DENIED_TOOLS` 常量；
- `deniedToolsForAgent({agent, config, coordinator})`：
  - authorization 未启用 → `[]`；
  - 用 `workflowCallerRole({exec:{agent}, coordinator, authorization})` 判定角色；
  - 仅 `evaluation` 返回 deny 列表（配置值或默认值去重）；operator/execution/guest/未绑定 → `[]`。

### 3. DshToolExposure（`src/runtime/dsh-tool-exposure.js`）

- 构造选项 `extraDenyForAgent?: (agent) => string[]`；
- `apply` 中：`roleDeny`（来自 `extraDenyForAgent`）优先叠加到普通 deny-list：
  - 普通规则保持：仅隐藏已观测的非核心非自有工具（core/own 仍豁免）；
  - **角色 deny 可以覆盖 core 与 Cairnline 自有工具**（例如 `cairnline_mission`），因此 evaluation 会话即使有完整 core 权限也会被隐藏写/执行/预算管理工具；
  - 签名不变时不重复 `restrict()`；角色绑定变化后重新计算 deny 并替换 restriction（DSH restriction 相交语义由 dispose 旧 restriction 处理）。
- 插件 `apply` 传入 `extraDenyForAgent: agent => deniedToolsForAgent({agent, config, coordinator: missionCoordinator})`。

### 4. 动态刷新

- `MissionBudgetCoordinator` 新增可选 `onChange` 回调；`bindSession` 保存绑定后调用（异常被隔离，不影响绑定成功）。
- 插件在 exposure 构造后设置 `missionCoordinator.onChange = () => exposure.refreshAll()`。
- 效果：`cairnline_mission bind` / `cairnline_workflow claim` 把 session 绑定为 evaluation/execution 后，`DshToolExposure.refreshAll()` 立即重算每个已 attach agent 的 deny 集合并应用新 restriction，无需等待 `tools/change`。
- `authorization.enabled=false` 时 `deniedToolsForAgent` 返回 `[]`，行为完全不变。

## 证据

- `tests/evaluator-isolation.test.js`（3/3）：
  1. 单位：enabled 时 eval 得到默认/自定义 deny 列表，exec/operator/guest 为空；空列表不拒绝；disabled 不拒绝；缺省 key 用默认列表；
  2. 插件：注册 read/write/pwsh + coreTools；初始三 agent filters=0；operator create + bind eval-1 evaluation 后 `onChange` 立即给 eval agent 加 restriction，deny 含 write/pwsh/cairnline_mission、不含 read/cairnline_workflow；operator 与未绑定 exec 无 restriction；再 bind exec execution 后 eval deny 签名稳定、exec 仍无 restriction；
  3. disabled 时 evaluation 绑定后 eval agent 无 restriction。
- `evals/suites/m2-evaluator-isolation.mjs` → `evals/reports/m2-evaluator-isolation.{json,md}`（4/4）。
- 全仓库测试 **93/93**（原 90 + 本 ADR 3）；其它 eval 套件保持通过。

## 明确未实现 / 后续

- 这是 DSH 可见工具层的 deny-list，不是 OS/容器级只读沙箱；评估器若通过外部后端/子进程运行，仍由未来容器/后端策略约束；`bash`/`edit` 等仅在被 DSH 注册时才会进入 deny（未注册工具不会出现在可见集合）；
- 只对 `evaluation` 角色生效；execution 仍可写/执行（预期）；
- artifact 引用钉住/自动 GC、并行 DAG、合并队列、HITL、ACP/CLI/容器 adapter、真实 DSH 宿主 + 实 provider 端到端。
