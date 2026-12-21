# ADR-0026：cairnline_workflow 工具授权策略（角色化 action ACL，opt-in）

> [English](0026-workflow-authorization.en.md) | 中文

- 状态：Accepted
- 日期：2026-12-20
- 里程碑：M2 主体第十一片（承接 ADR-0022/0023）

## 背景

`cairnline_workflow` 暴露了 create/plan/arm/start/claim/submit/evaluate/cancel/resume/recover 等敏感动作，但此前任何能调用该工具的会话都能执行全部动作：execution 工人可以自己 evaluate，evaluation 会话可以 cancel mission，普通未绑定 session 可以创建/取消任务。ADR-0023 已把 execution/evaluation session 绑定到 mission role，本 ADR 以最小结构化的 action ACL 对它加以利用；不引入用户/操作系统级认证。

## 配置

`config.mission.authorization = { enabled: false, operatorSessions: [], allowedRoles: {} }`（`src/config.js` 默认 **disabled**，保持既有单操作员测试/行为不变）。

- `enabled: true` 时启用检查；
- `operatorSessions`: 视为 operator 的未绑定 session id 列表；
  - 为空/省略时：任何未绑定 session 都视为 operator（单操作员兼容模式）；已绑 execution/evaluation 的 session 仍保持其绑定角色；
  - 非空时：只有列表中的未绑定 session 是 operator，其余未绑定 session 是 guest；
- `allowedRoles`: 可选 per-action 覆盖，例如 `{ evaluate: ['operator','execution'] }`；未指定时使用默认表。

## 角色解析（`src/mission/workflow-authorization.js`）

- `workflowCallerRole({exec, coordinator, authorization})`：
  1. 无 `exec.agent.session.id` → `guest`；
  2. `coordinator.roleForSession(sessionId)` 返回 `execution` 或 `evaluation` → 该角色（绑定来自 `missions.json`，与 ADR-0022/0023 一致）；
  3. 否则若 `operatorSessions` 非空：在列表 → `operator`，否则 `guest`；为空 → `operator`。
- **注意**：operator 若用自己的会话执行 `claim`（默认 sessionId 即调用会话），会被绑定为 execution 角色，之后该会话按 execution 权限检查（不能 cancel/evaluate 等）。需要分开角色时，operator 应传独立的 worker `sessionId`，或使用 `allowedRoles` 自定义/由独立 evaluator session 评估。

### 默认 action→roles

| action | 默认允许角色 |
|---|---|
| `create`, `plan`, `arm`, `start`, `resume`, `cancel`, `recover` | `operator` |
| `list`, `status` | `*`（operator/execution/evaluation/guest） |
| `claim`, `submit` | `operator`, `execution` |
| `evaluate` | `operator`, `evaluation` |

## 强制点

- `workflowTool.execute` 在解析 action 后、执行任何状态操作之前调用 `assertWorkflowAuthorized({action, exec, config, coordinator: missionCoordinator})`。
- 不允许时抛 `Error`，`.code='CAIRNLINE_WORKFLOW_FORBIDDEN'`，`.role` 与 `.action` 标注上下文，消息含 allowed roles；不会触碰 MissionRuntime/账本。
- 未允许的角色无法 create/plan/arm/start/cancel/resume/recover/claim/submit/evaluate；`list/status` 对所有人开放。
- `authorization.enabled=false` 时返回 `{allowed:true, role:'unrestricted'}`，原有行为完全保留。
- 导出：`authorizeWorkflowAction`、`assertWorkflowAuthorized`、`workflowCallerRole`、`DEFAULT_WORKFLOW_ACTION_ROLES`。

## 证据

- `tests/workflow-authorization.test.js`（3/3）：
  1. 单位：operator/guest/execution/evaluation 角色解析、默认允许/拒绝、`allowedRoles` 覆盖、disabled permissive、空 `operatorSessions` 兼容；
  2. 插件 + 绑定会话：operator create/plan/arm/start/claim（worker sessionId 独立）；execution 会话 status/submit 允许，evaluate/cancel/create 全部 `CAIRNLINE_WORKFLOW_FORBIDDEN`；evaluation 会话 claim/cancel 被拒，evaluate 允许并完成 mission；guest 只能 list/status；
  3. 启用 authorization 且 `operatorSessions:[]` 时未绑定 session 可 create，绑定为 evaluation 的 session 仍不能 cancel、可 status。
- `evals/suites/m2-workflow-auth.mjs` → `evals/reports/m2-workflow-auth.{json,md}`（4/4）。
- 全仓库测试 **90/90**（原 87 + 本 ADR 3）；其它 eval 套件保持通过。

## 明确未实现 / 后续

- 真实用户/操作系统身份认证与角色管理（operatorSessions 是配置级信任，不是鉴权系统）；
- `cairnline_workflow` 的可见性隐藏（隐藏工具本身）、对其它 Cairnline/DSH 工具的细粒度 action ACL（目前仍用 policy 规则 engine 的 tool/args 匹配）；
- 评估器只读能力约束（evaluation 会话仍可调用任意可见工具，需后续与策略/能力清单结合）；
- artifact 引用钉住/自动 GC、并行 DAG、合并队列、HITL、ACP/CLI/容器 adapter、真实 DSH 宿主 + 实 provider 端到端。
