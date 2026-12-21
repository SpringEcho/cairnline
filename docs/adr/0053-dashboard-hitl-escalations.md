# ADR-0053：Dashboard HITL 冲突升级视图 + 人工解决表单/端点（M3 第二十一片）

> [English](0053-dashboard-hitl-escalations.en.md) | 中文

- 状态：Accepted；日期：2026-12-20；里程碑：M3 `0.3.0-alpha.0` 进行中

## 实现（`src/ui/dashboard.js`）

- `buildDashboardState({runtime, ledger?, coordinator?, mergeQueue?, now?})` 新增：
  - `escalations`: mergeQueue.escalationsList()（id/itemId/conflicts/status/resolvedBy/note/resolvedAt）；
  - `conflictMissions`: mergeQueue.status().conflictMissions。
- `renderDashboardHtml` 新增 “HITL conflict escalations” 表格：
  - open escalation 显示冲突文件、status open，以及 HTML 表单 `POST /api/escalations/<itemId>/resolve`（resolvedBy 默认 human、note 输入框、Resolve 按钮；字段经 escapeHtml 转义）；
  - resolved escalation 显示 `resolvedBy: note`，不再显示表单；
  - 无 escalation 显示空状态提示。
- `createDashboardServer({..., mergeQueue?})`：
  - 新增 `POST /api/escalations/:itemId/resolve`：仅在挂载 mergeQueue 且提供 resolveEscalation 时可用；读取 JSON 或 application/x-www-form-urlencoded body（上限 64KB，超限 413）；调用 `mergeQueue.resolveEscalation(itemId,{resolvedBy,note})` → 成功 303 redirect `/`（no-store），无 open escalation 404，未挂载 mergeQueue 404；
  - 其他非 GET/HEAD 请求仍 405；`/api/state` 包含 escalations/conflictMissions。
- 证据：`tests/dashboard-hitl.test.js` 2/2（state/HTML 表单；POST urldocoded resolve 303、escalation resolved by alice/note、HTML 不再显示表单、unknown/unattached 404）；`tests/mission-dashboard.test.js` 3/3 保持通过（GET/405/转义/空状态）；全仓库测试 163/163。

## 未实现 / 范围

- Dashboard 仍是独立本地服务（非 DSH Web slot）；CLI `scripts/dashboard.mjs` 尚未自动挂载 queueFile 的 MergeQueue；无认证/CSRF（仅 localhost 设计）；POST 只是记录人工 escalation 解决，不驱动冲突 mission 实际完成或通知；自包含容器运行时/实际执行/adapter、本地小模型随包嵌入、0.3.0-beta 其余项仍待做。

> 2026-12-20 加固（ADR-0054）：resolve 端点默认要求随机 token + Origin/Sec-Fetch-Site 校验，resolveEscalation 走 MergeQueue 文件锁；原“无认证/无 CSRF”描述已过时。
