# ADR-0030：基础看板（只读本地 Dashboard + CLI）

> [English](0030-basic-dashboard.en.md) | 中文

- 状态：Accepted
- 日期：2026-12-20
- 里程碑：M2 主体第十五片（M2 交付项：基础看板）

## 背景

M2 要求提供基础看板。此前只能通过 `cairnline_workflow status` 文本或直接读 JSONL 查看 mission/预算/评估状态；本 ADR 提供一个零外部依赖、只读、默认仅绑定 localhost 的基础看板：服务端渲染 HTML + `/api/state` JSON，配一个本地 CLI。

## 实现（`src/ui/dashboard.js`、`scripts/dashboard.mjs`）

- `buildDashboardState({runtime, ledger?, coordinator?, now?})`：
  - `missions[]`：id、goal、status、revision、planVersion、blockedReason、tasks（id/goal/status/attemptCount）、attempts（id/taskId/epoch/status/workerId/sessionId/error）、evaluations（taskId/attemptId/verdict/evaluatorId/reason）；
  - `accounts[]`：从 BudgetLedger accounts Map 投影 kind/parentId/limits/settled/reserved；
  - `roleBindings[]`：从 MissionBudgetCoordinator missions Map 投影 session→role；`counts` 按状态计数；`generatedAt`。
- `renderDashboardHtml(state)`：
  - 纯服务端 HTML，无外部脚本/样式/字体；meta refresh 5s；统计卡片、Missions/Attempts/Evaluations/Budget accounts/Role bindings 表格；空白状态提示；
  - 所有 mission 可控内容（id/goal/error 等）经 `escapeHtml`（`& < > " '`）转义，防止模板注入；预算用 settled+reserved / limits 展示（无限额显示 ∞）；链接 `/api/state`。
- `createDashboardServer({runtime, ledger?, coordinator?, host='127.0.0.1', port=0, now?})`：
  - 仅 `GET`/`HEAD`；`/`、`/index.html` → HTML；`/api/state` → JSON（`cache-control: no-store`）；其他路径 404；非 GET/HEAD 返回 405 + `Allow: GET, HEAD`；异常返回 500 JSON；
  - 返回 Promise，监听后 resolve `{server, host, port, url, close()}`；`port:0` 用临时端口；默认只绑定 `127.0.0.1`，无写接口、无认证（仅本地只读视图）。
- `scripts/dashboard.mjs`：`node scripts/dashboard.mjs --data-dir <dir> [--host 127.0.0.1] [--port 4310]`；从 `<dir>/mission/events.jsonl` 重建 MissionRuntime；若 `<dir>/ledger/events.jsonl` 存在则以 JsonlLog 重建 BudgetLedger；打印地址，SIGINT/SIGTERM 优雅关闭。
- 自 `src/index.js` 导出 `buildDashboardState`、`renderDashboardHtml`、`createDashboardServer`。

## 证据

- `tests/mission-dashboard.test.js`（3/3）：
  1. 状态投影：completed mission、task done、attempt settled、evaluation pass、ledger account 限额；
  2. HTML 转义：goal `<script>alert("x")</script> & "quoted"` 被转义，id `m<x>` 被转义，无原始 script 标签/外部脚本；
  3. HTTP：`/api/state` 200 JSON、`/` 200 HTML、未知路径 404、POST 405 + Allow GET、空状态正常、close 成功。
- `evals/suites/m2-dashboard.mjs` → `evals/reports/m2-dashboard.{json,md}`（4/4，另覆盖 role bindings/accounts 投影）。
- 全仓库测试 **104/104**（原 101 + 本 ADR 3；本 ADR 与 ADR-0029 同批交付）。
- 其他 eval 套件保持通过。

## 明确未实现 / 后续

- 本看板是**独立本地只读 HTML/JSON 服务 + CLI**，尚未嵌入 DSH Web client slot（需真实客户端插件/构建接入）；
- 无认证/授权（设计为 localhost 只读；若暴露到非本地需前置反向代理鉴权）；无写操作/审批/事件流推送（5 秒 meta refresh 轮询）；
- 未展示 artifact 元数据/账本原始事件时间线/压缩摘要；真实 DSH 宿主 + 实 provider 强杀恢复端到端验收仍待做。
