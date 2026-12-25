# ADR-0085：审核 UI（proposals / memory pending_review）与 accepted 提案落地自动化（人工触发、永不自动 apply）

- 状态：Accepted
- 日期：2026-12-25
- 里程碑：M4 `0.4.0-alpha.0`

## 背景

`docs/m4-gates.md` 记录的 M4 缺口有两个与本切片直接相关：

1. `memory` / `proposals` 已有工具与 API（ADR-0068、ADR-0069），但只有 `mergeQueue` 的冲突 escalation 在 dashboard 上有表单；`pending_review` 的提案与 global `pending_review` 记忆没有独立审核面板。
2. `ProposalPipeline.review()` 只把 accepted 提案记为记录（`applied:false`），没有把 accepted 提案落成可审阅文件的流程；PROPOSAL→PR / eval suite / skill 版本化仍是空白。

约束：本机无 API key、无外网依赖；dashboard 保持零前端构建、零外部脚本、默认只监听 `127.0.0.1`；`createDashboardServer` 的既有调用方（`scripts/dashboard.mjs`、各测试）必须向后兼容；`src/index.js` 本切片不改（由其他并行改动持有），接线只给建议。

## 选项

- 选项 A：新建独立 SPA 审核前台（Vite/React + 新服务进程）。优点：交互丰富。缺点：新增构建链与依赖、重复实现鉴权、偏离 dashboard 的零依赖定位。**未采用。**
- 选项 B：沿用 `src/ui/dashboard.js` 的服务端渲染页面，追加两个审核分区 + 两个 POST 端点，鉴权完全复用 escalation resolve 的「每进程随机 token + Origin / Sec-Fetch-Site」模式。优点：无新依赖、语义一致、可离线测试。缺点：页面整体 5 秒 meta refresh，填写备注时可能被刷新打断；无细粒度角色。**采用。**
- 选项 C：accepted 提案直接写入 `evals/`、`skills/`、`policy/` 等 live 目录并翻 `applied:true`。优点：一步到位。缺点：审核结论被工具调用/模型放大为生产变更，违背 ADR-0069「accepted 仍是记录」的边界，且无法离线审阅。**未采用。**
- 选项 D：accepted 提案只生成到显式 `outDir` 下的草稿文件（`evals/`、`skills/`、`policy/`、`context/` 子目录），记录 `materialized` 元数据，`applied` 永远保持 `false`；合入 live 目录仍由人类另开 PR/PR 审核完成。优点：可审计、可幂等、不碰 live 资产。缺点：多一个显式步骤。**采用。**

## 决定

### 1. 审核 UI（`src/ui/dashboard.js`）

- `buildDashboardState({ runtime, ledger, coordinator, mergeQueue, proposals, memory, now })`：新增可选 `proposals`（`ProposalPipeline` 或数组）与 `memory`（`MemoryService` 或数组）。状态新增 `pendingProposals`（仅 `status==='pending_review'`，字段 `id/kind/category/title/status/evidence/targetVersion/draft/createdAt`）与 `pendingMemory`（仅 `status==='pending_review'` 的 global 记录，字段 `id/scope/kind/summary/content/source/topic/refs/importance/createdAt`）。依赖缺失或抛错时退化为空数组，不报错。
- `renderDashboardHtml(state, { token })`：新增两个分区：
  - **Human review · Proposals**：表格展示 pending 提案，`<details>` 展开 evidence 与 draft；表单 `POST /api/proposals/<id>/review`，按钮 `decision=accept|reject`，可填 `reviewer`/`note`。
  - **Human review · Memory (global pending_review)**：展示摘要与全文；表单 `POST /api/memory/<id>/review`，按钮 `decision=approve|reject`。
  - 两个分区都写明「人类审核入口 / Human review only」「Proposals never auto-apply (applied stays false)」「accepted proposals stay applied=false until a human merges them」。所有来自提案/记忆的文本（标题、类别、证据、draft、内容、token、reviewer、note）都经 `escapeHtml`；表单 `action` 中的 id 用 `encodeURIComponent` 编码；页面不输出任何 `<script>`。未传 `proposals`/`memory` 时只显示空态文案，不渲染任何审核表单。
- `createDashboardServer(options)`：`proposals`、`memory` 为可选入参；其余入参（`runtime`、`ledger`、`coordinator`、`mergeQueue`、`host`、`port`、`now`、`token`、`checkOrigin`、`allowUnauthenticatedWrites`）保持原语义。`token` 缺省时仍是每次启动随机 24 字节 hex，并渲染进页面隐藏字段。

**端点**

| 方法与路径 | 请求体（`application/x-www-form-urlencoded` 或 JSON） | 成功 | 语义 |
| --- | --- | --- | --- |
| `POST /api/proposals/:id/review` | `decision=accept\|reject`，`reviewer`（默认 `human`，截断 200）、`note`（截断 4000）、`token`（或头 `x-cairnline-token`） | `303 Location: /` | 只调用 `proposals.review()`；不生成文件、不置 `applied` |
| `POST /api/memory/:id/review` | `decision=approve\|reject`（兼容 `approved=true\|false`）、`token`（或头 `x-cairnline-token`） | `303 Location: /` | 仅当记录当前为 `pending_review` 才调用 `memory.review(id,{approved})` |

**校验顺序与状态码**（与 escalation resolve 一致的模式）：Origin 存在但 host 不等于请求 `Host` → `403 {"error":"origin rejected"}`；`Sec-Fetch-Site` 存在且不是 `same-origin`/`none` → `403 {"error":"cross-site request rejected"}`（`checkOrigin:false` 仅测试用）；依赖未接入 → `404`（`proposal pipeline not attached` / `memory service not attached`）；请求体 > 64 KiB → `413`；token 缺失/错误 → `403 {"error":"missing or invalid CSRF token"}`（`allowUnauthenticatedWrites:true` 仅测试用）；id 解码失败/为空/含 NUL/超 256 字符 → `400`；`decision` 非法 → `400`；提案不存在/记忆不存在 → `404`；提案已非 `pending_review`（`PROPOSAL_NOT_PENDING`）或记忆已非 `pending_review` → `409`；对审核路径的非 POST 请求 → `405` + `Allow: POST`；其余非 GET/HEAD 请求仍为 `405`。
说明：提案评审的 400/404/409 分别来自 `PROPOSAL_INVALID_DECISION` / 未知 id / `PROPOSAL_NOT_PENDING`，没有新增错误码。

**dashboard CLI（`scripts/dashboard.mjs`）**：运行时若存在 `<dataDir>/learning/proposals.json` 就构造 `ProposalPipeline`，若存在 `<dataDir>/memory/records.json` 就构造 `MemoryService`（`auditFile=<dataDir>/memory/audit.jsonl`），并传给 `createDashboardServer`；文件缺失或损坏只打印告警并将对应依赖置空，不阻止启动。用法不变：`node scripts/dashboard.mjs --data-dir <dir> [--host 127.0.0.1] [--port 4310]`，浏览器打开打印出的 URL 即可审核。

### 2. 提案落地自动化（`src/learning/proposal-materializer.js`）

- `MATERIALIZE_KINDS` 与写入路径（相对 `outDir`）：

| kind | 相对路径 | 内容 |
| --- | --- | --- |
| `eval-case` | `evals/<id>.json` | JSON：溯源字段 + `draft`（含 `draft.case`） |
| `skill-draft` | `skills/<id>.md` | Markdown：溯源表 + Review note + Draft(JSON fenced) + Evidence |
| `policy-rule` | `policy/<id>.md` | 同上（含 `draft.rule.effect`） |
| `context-adjustment` | `context/<id>.md` | 同上（含 `draft.adjustment`） |

- `materializeAccepted(proposals, { outDir, now })`：`proposals` 可以是 `ProposalPipeline`（通过新增的 `pipeline.markMaterialized(id, meta)` 回写并持久化）或普通提案数组（原地写 `materialized` 字段）；`outDir` 必填并 `path.resolve`；`now` 可传毫秒数或返回毫秒的函数（缺省 `Date.now`）。
  - 选择条件：`status === 'accepted'` 且没有 `materialized.at`。`pending_review`、`rejected` 及其他状态计入 `skipped.{pending,rejected,other}`，不写任何文件。
  - 产物溯源字段：`schema:'cairnline.proposal-materialization/v1'`、`id`、`kind`、`category`、`title`、`status`、`targetVersion`、`evidence`、`reviewer`(=`reviewedBy`)、`reviewedAt`、`reviewNote`、`decision:'accepted'`、`generatedAt`(=`now`)、`applied`（复制提案值，始终为 `false`）、`draft`。Markdown 里对应 `Provenance` 表、`Review note`、`Draft`、`Evidence` 各节，并明确标注「not an active skill/policy rule」。
  - 文件路径安全：id 必须匹配 `/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/` 且不含 `..`，否则 `unsafe-id` 跳过；未知 kind 为 `unsupported-kind` 跳过；两者都不创建目录。
  - 幂等/不覆盖：文件以 `flag:'wx'` 独占创建；目标已存在时读入比对——内容完全相同则 `action:'present'`，不重写、仍补记 `materialized`（可恢复「文件已写但元数据未落盘」的崩溃窗口）；内容不同则 `action:'conflict'`，保留原文件、不标记 `materialized`、不抛错。已有 `materialized.at` 的提案直接 `already-materialized`，不再触碰文件。
  - `materialized` 元数据：`{ at, path:'<子目录>/<文件名>', outDir:<绝对路径>, sha256:<内容 sha256> }`；`markMaterialized` 只写 `materialized` 与 `updatedAt`，**从不修改 `applied`**。`materializeAccepted` 不读写任何 live `policy/`、`skills/`、`evals/` 目录，不改 policy engine、技能目录或 eval suite。
  - 返回值：`{ outDir, generatedAt, items:[{id,kind,path,outDir?,sha256?,action}], counts:{materialized,alreadyMaterialized,present,conflict,unsupportedKind,unsafeId}, skipped:{pending,rejected,other} }`；`action` 取值 `materialized | already-materialized | present | conflict | unsupported-kind | unsafe-id`。
  - 已 materialize 的提案与第一次的 `outDir` 绑定：换 `outDir` 再跑不会重复生成（需要另存请复制提案记录或人工清理其 `materialized` 字段）。
- `ProposalPipeline`（`src/learning/proposals.js`）新增 `markMaterialized(id, materialization)`：未知 id 返回 `null`；`at` 取 `materialization.at`（有限数）否则 `this.clock()`；原子落盘由既有 `_save()` 完成；`applied` 不参与赋值。
- **CLI** `scripts/materialize-proposals.mjs`（不自动运行；`package.json` 的 script 由主线添加）：
  - `node scripts/materialize-proposals.mjs --data-dir <dir> [--out <dir>]`：读 `<dir>/learning/proposals.json`；`--out` 缺省 `<dir>/materialized`。
  - `node scripts/materialize-proposals.mjs --file <proposals.json> --out <dir>`：显式指定提案文件（同时给 `--data-dir` 时 `--out` 可省略）。
  - 逐条打印 `<action> <kind> <id> -> <绝对路径>`（冲突时附 expected/existing sha256）与 `Summary: materialized=… already=… present=… conflict=… skippedPending=…`，最后一行声明 `applied=false`、未自动应用到 live 目录。
  - 退出码：正常（含无 accepted、仅 pending、提案文件不存在）为 `0`；参数错误（既无 `--data-dir` 也无 `--file`，或 `--file` 无对应 `--out`/`--data-dir`）、提案库损坏、存在 `conflict`/`unsupported-kind`/`unsafe-id` 时为 `1`。只给 `--data-dir` 且文件不存在时打印 `No proposals file at …; nothing to materialize.` 并以 `0` 退出。

### 3. 测试

- `tests/proposal-materializer.test.js`（5 个用例）：四种 kind 各生成对应文件、pending/rejected 不生成、`applied` 始终 `false`、溯源字段与 markdown 内容；持久化后重开仍幂等且文件内容/mtime 不变；同内容已存在（无元数据）→ `present` 不重写、不同内容 → `conflict` 保留原文件且不标记；`unsafe-id`/`unsupported-kind` 不越界写；CLI `--data-dir`/`--file`/无 accepted/缺文件/缺参数。
- `tests/dashboard-review.test.js`（4 个用例）：state/HTML 只列 pending、转义用户内容与 token、标注人类审核/永不自动生效、数组输入与缺依赖空态；提案端点无 token/坏 token/坏 Origin/`cross-site`/`same-site` 均 `403` 且状态不变，GET `405`，非法 decision `400`，正确 token+`same-origin` → `303` 并 accept/reject，重复审核 `409`，未知 id `404`，header token + JSON body 可用，审核后不再出现表单；记忆端点同样校验并可 approve/reject，pending 不可召回、approve 后按 scope 可召回，非 pending `409`、未知 `404`；无依赖时审核 POST `404`。
- 运行：`node --test tests/proposal-materializer.test.js tests/dashboard-review.test.js`（以及既有 `proposal-pipeline.test.js`、`mission-dashboard.test.js`、`memory-service.test.js`、`driver-proposal-hook.test.js` 回归）。CLI 用例在无法 `spawn` 子进程的受限沙箱（`EPERM`）里会 `t.skip`，需在非沙箱环境或按 CLI 手工验证。

### 4. `src/index.js` 接线建议（本切片未改该文件，行号基于当前工作树）

1. 第 22 行 import 改为同时引入 `createDashboardServer`：`import { buildDashboardState, createDashboardServer } from './ui/dashboard.js'`（第 64 行已经导出三者）。
2. 第 24 行后新增：`import { materializeAccepted } from './learning/proposal-materializer.js'`；第 76 行导出可追加 `materializeAccepted, MATERIALIZE_KINDS`。
3. 可选的进程内 dashboard：`apply()` 是同步函数，而 `createDashboardServer` 返回 Promise，因此用 `.then` 保存句柄 + `ctx.effect` 关闭。位置放在 `missionRuntime` 构造之后（第 459 行之后、第 460 行 `autoPilot` 之前），因为此时 `ledger`(446)、`missionCoordinator`(450)、`missionRuntime`(456)、`proposals`(439)、`memory`(437) 均已就绪：
   ```js
   let dashboardHandle = null
   if (config.dashboard?.autoStart === true) { // config.js:172 已有 { autoStart:false, host:'127.0.0.1', port:4310 }
     createDashboardServer({
       runtime: missionRuntime, ledger, coordinator: missionCoordinator, mergeQueue: null,
       proposals, memory, host: config.dashboard.host ?? '127.0.0.1', port: config.dashboard.port ?? 4310,
     }).then((h) => { dashboardHandle = h }).catch(() => { /* dashboard must never block plugin load */ })
     if (typeof ctx.effect === 'function') ctx.effect(() => () => { try { dashboardHandle?.close() } catch { /* already closed */ } })
   }
   ```
   `index.js` 当前不构造 `mergeQueue`，所以这里传 `mergeQueue: null`（escalations 分区为空，不影响 proposals/memory 审核）。若不想在插件进程内起服务，可跳过本步，只用 `scripts/dashboard.mjs`（本切片已接线）。
4. 工具 `cairnline_dashboard` 第 400 行的 `buildDashboardState({ runtime: missionRuntime, ledger, coordinator: missionCoordinator, mergeQueue: null })` 追加 `proposals, memory`，让工具输出也带 pending 审核列表。
5. `cairnline_proposals`（第 383–389 行）建议加 `materialize` action（仅 `full` preset 注册，见第 411 行）：第 384 行 description 加 `/materialize`；第 386 行 `action.enum` 加 `'materialize'`，`properties` 加 `outDir: { type: 'string' }`；第 388 行 `execute` 在 `status` 分支前加：
   ```js
   if (a === 'materialize') {
     if (!args.outDir) throw new Error('cairnline_proposals materialize requires outDir (staging directory, never a live policy/skill/evals directory)')
     const r = materializeAccepted(proposals, { outDir: path.resolve(dataDir, String(args.outDir)) })
     return { summary: JSON.stringify({ outDir: r.outDir, items: r.items, counts: r.counts, skipped: r.skipped, applied: false }) }
   }
   ```
   关键约束：`review` action 与 `materialize` 保持独立，`review(accept)` 不得隐式调用 `materializeAccepted`；`materialize` 只处理已 accepted 且未 materialize 的提案，`applied` 仍为 `false`。

## 后果

- 正面：本地浏览器即可完成提案 accept/reject 与 global 记忆 approve/reject，且与 escalation resolve 共用同一套 CSRF/Origin 语义；accepted 提案可一键落成带完整溯源（evidence/targetVersion/reviewer/decision/generatedAt）的草稿文件，重复运行不重写、不重复生成，永远不会改动 live policy/skill/eval suite 或翻转 `applied`；`createDashboardServer` 向后兼容；无新增运行时依赖。
- 负面/遗留风险：
  - `materialized` 绑定首次 `outDir`，换目录不会重新生成；如需迁移需人工处理提案的 `materialized` 字段。
  - CLI 与常驻插件可能并发写 `proposals.json`（两者都是整文件读-改-原子 rename），后写者可能覆盖先写者的 `materialized` 元数据；文件本身因 `wx` + 内容比对不会损坏，下次运行会以 `present` 自愈。生产上建议人工触发 CLI 时短暂停写或由单进程持有。
  - 文件已存在且内容不同（例如人工改过草稿）时只报告 `conflict` 并退出 1，需要人工决定是否删除/改名后重跑。
  - 审核页沿用 5 秒 meta refresh，填写 `note` 时可能被刷新打断（既有限制，未在本 ADR 改动）。
  - dashboard 默认只监听 `127.0.0.1`；若显式绑定到非回环地址，随机 token + Origin 校验是唯一门禁，应配合反向代理/防火墙。
  - `memory.review()` 本身允许把任意记录在 approved/rejected 间翻转；dashboard 端点已加「仅 `pending_review`，否则 409」前置检查，但 `cairnline_memory` 工具的 `review` action 仍可直接改非 pending 记录（属 `src/index.js`/`memory-service.js` 范围，建议后续收紧）。
  - 测试中发现既有缺陷（未改 `src/memory/memory-service.js`，不在本切片所有权内）：`recall()` 未传 `scope`/`scopes` 时 `allowedScopes = new Set(null)` 为空 Set 且为 truthy，导致所有记录被跳过、无 scope 的 recall 恒返回 `[]`；显式传 `scope` 正常。本切片测试用 `scope:'global'` 规避，建议主线修复（`allowedScopes` 无 scope 时应为 `null`）。
  - `scripts/check.mjs` 通过 `spawnSync(node --check)` 逐个检查文件；在禁止子进程的受限沙箱里全部文件都会报 `EPERM`（含未改动文件），需要用非沙箱环境运行。本切片在沙箱内用 PowerShell 逐文件 `node --check`（179 个 JS/MJS 全部通过）并校验三个 JSON 作为等价验证。
  - `package.json` 的 scripts 入口与 `scripts/m4-*`、`docs/m4-gates.md`、`README` 未在本切片更新，由主线合入。

## 主线集成注记（2026-12-25）

- 以下两处已由主线修复：`MemoryService.recall()` 无 scope 时 `allowedScopes` 现为 `null`（不再 `new Set(null)`）；`MemoryService.review()` 仅允许 `pending_review` 记录流转，否则抛 `MEMORY_NOT_PENDING`（`cairnline_memory` 工具的 `review` action 不再能翻转已审核记录）。回归测试：`tests/memory-recall-regression.test.js`。
- `src/index.js` 已接线：`cairnline_proposals` 新增 `materialize` action（`outDir` 必填，相对路径解析到 `dataDir` 下，返回 `applied:false`）；`cairnline_dashboard` 的 state 传入 `proposals`/`memory`；`config.dashboard.autoStart=true` 时在 `apply()` 内异步启动面板（best-effort，dispose 时 close）。接线测试：`tests/review-ui-wiring.test.js`。
- `package.json` 已加入 `proposals:materialize`；`docs/m4-gates.md`、`README`、`CHANGELOG`、`QUICKSTART`、`docs/STRONGER.md` 已同步。
