# 事故与修复记录：Cairnline M1 在 live web profile 自锁（2026-12-20）

> [English](2026-12-20-cairnline-live-lockout-and-repair.en.md) | 中文

> 独立事故日志，不并入 CHANGELOG。时间均为当前验证环境时间（Asia/Shanghai，UTC+8）。
> 受影响会话：`session-916cc06c-4fd7-40c6-8b70-7fd91acb5a88`（旧长会话）、`session-62a8c583-1d99-4886-b4e4-c84a8c85962c`（修复会话）。

## 1. 结论

启用 `@cairnline/bundle@0.1.0-alpha.0` 后，旧长会话在同一个 turn 内被两层默认行为连续击中：

1. **工具面被砍到 4 个**：热重载后 `request/header.tools` 从 115 个变为 `cairnline_budget`、`cairnline_tool_search`、`cairnline_tool_activate`、`cua_run_code` 四个；下一步调用 `pwsh` 直接返回 `unknown tool "pwsh"`。
2. **预算锁死**：启用后仅 7 次主对话 + 9 次 auto-review 就把默认 5,000,000 `tokensIn` 用掉 4,873,410；第 8 次请求预留 470,432 被拒，此后该会话连用户消息都进不了模型。tools 预算闸门还会拒绝工具调用，堵死自救路径。

没有模型推理死循环，也没有账本算错：估算 455,321→469,644，实际结算 476,141→491,260，逐笔吻合。根因是**默认预算口径/阈值不适用于已重载的长会话 + 缺少恢复通道**，以及**渐进披露在热重载时用残缺目录构造 allow-list**。

## 2. 事故时间线（2026-12-20）

| 时间 | 事件 | 证据 |
|---|---|---|
| 00:02:39 | turn 7 开始：用户要求启用 Cairnline、重启 dsh 并设定定时重启 | 会话日志 `turn/start {turn:7}` |
| 00:06:02–00:06:15 | step 14 通过本地代理执行 `dsh plugin --profile web add <repo>`，exit 0；@cairnline/bundle 进入 live web profile | `tool/result` step 14：`done in 4.3s`、dependencies/bundles 含 cairnline |
| 00:06:15.952 | 运行中的同一 PID 21408 热加载 Cairnline，账本为 916 会话新建账户（5M/1M/50M micros/5000） | `account.opened`；进程启动时间仍为 12-19 16:12:03 |
| 00:06:17 | 新 `request/header` 只有 4 个工具（热重载前 115 个） | session.v4.jsonl.zstd 两条 request/header |
| 00:06:17 | step 15 调 `pwsh` 核对配置失败：`Error: unknown tool "pwsh"` | `tool/result` step 15 |
| 00:06:17–00:07:26 | 仅靠 `cua_run_code` 的 Node 维持：读文档、写 `scripts/restart-dsh.ps1`、做语法检查/DryRun | step 16–22；7 次 conversation + 9 次 auto-review 结算 |
| 00:07:30 | step 23 主对话预留 470,432 被拒；turn 7 以 error 结束 | `budget.reserve_denied`；`turn/end turn:7 error` |
| 00:07:54 | 用户在同一会话发截图问「这是怎么回事」，预留 470,528 再次被拒，模型未运行 | `turn:8`、第二条 `budget.reserve_denied` |
| 00:09:08 | 用户另开会话（本修复会话）62a8c583，新账户从零记账 | `account.opened 62a8c583` |
| 00:13:51 起 | 修复会话获 `danger-full-access` / approval never；取证发现 **没有任何真实重启或计划任务注册发生** | 本会话 system-reminder；turn 7 全部工具调用审计 |
| 00:16:39 | 修复方写入临时安全覆盖：live profile patch 将 `context.progressiveTools=false`、`budget.enabled=false` | `profiles/web/cordis.patch.yml` mtime 16:16:39Z（本地 00:16:39） |
| 00:17–00:18 | 用户从 live `package.json` 的 `dsh.profile.bundles` 移除 `@cairnline/bundle`，插件卸载；修复会话停在已结算 4,188,798，未被拦死 | PID 仍 21408；bundles 缺 cairnline；dependency 仍在；`cairnline_budget` 已不可用 |
| 00:18–00:19 | 离线修复：备份快照；改代码；跑测试；`budget-admin.mjs` 为两个账户追加限额调整 | 见下节；ledger 事件 `budget.limit_changed` |
| 00:19:02 / 00:19:39 | 加固后的 `restart-dsh.ps1` 字节校验通过、DryRun exit 0，正确识别 PID 21408 | `$DSH_HOME/cairnline/logs/restart.log` |
| 00:20:16 | 无害探针计划任务 `Cairnline-Repair-Probe-*` 由 Task Scheduler 以 `<operator>` 触发，LastTaskResult=0，随后注销 | `$DSH_HOME/state/20261220-cairnline-repair/task-probe/result.txt` |
| 00:19:47 前后 | 在应急覆盖保护下把 bundle 加回 live profile；热重载后 `cairnline_budget` 重新可调用并读到新限额 100,000,000 | 本会话工具结果；PID 未变 |

## 3. 账本证据（旧会话 916cc06c）

| 用途 purpose | 调用数 | 结算 tokensIn | 结算 tokensOut |
|---|---:|---:|---:|
| conversation | 7 | 3,367,137 | 13,143 |
| auto-review | 9 | 1,506,273 | 1,241 |
| 合计 / 限额 | 16 | **4,873,410 / 5,000,000 (97.5%)** | 14,384 / 1,000,000 |

- 请求 1（被拒）：`4,873,410 + 470,432 = 5,343,842 > 5,000,000`，剩余 126,590；请求 2（用户截图）：`+470,528` 同样被拒。
- 主调用的 7 次估算输入 455,321–469,644，实际 476,141–491,260；auto-review 预留约 148,793–151,776，实际 166,183–170,287。
- DSH 底栏 `64.5M tok / 7 轮 188 步` 是会话累计显示（含启用前历史），不是 Cairnline 账本（启用时才从 0 开账）。
- auto-review 是 `@deepseek-ai/dsh-experimental-auto-review`：旧会话 permission preset 为 `auto`，每个工具调用前用当前模型额外审一次，不缓存、不截断；旧实现把它与主对话记在同一账户，占 30.9%。

## 4. 根因

### R1 渐进披露的 allow-list 取自残缺目录（P0）

旧 `DshToolExposure.attach()` 用宿主层 `this.ctx.tools.getAll()` 构造 `active`，再 `agent.ctx.tools.restrict({ allow })`。在 live 热重载时刻宿主层快照只含 Cairnline 自有工具；DSH 内置工具是 agent-scoped 且稍后才注册，于是 allow-list 把未见过的继承工具全数隐藏。搜索目录同样残缺，所以 `pwsh/read/write` 无法再被搜回。旧单测的 FakeCtx 把全部工具预注册在 host，未覆盖热重载时序。

### R2 预算默认值与重会话不匹配，且撞顶后无生路（P0）

- 输入 token 每步整段重发；该会话主调用约 48 万/次，另有 auto-review 约 17 万/次，5M 只够约 7 步而不是 188 步。
- 账户 limits 在 `account.opened` 固化；配置默认值改大不会回溯已有账户。旧实现没有任何重置/调限工具或 CLI。
- `tools/pre-execute` 在 `hardExceeded` 时也拒绝工具，模型无法查账本、做压缩或修复。
- 默认价格表为空，`costMicros` 始终 0，只有 token 桶实际限流（不是本次锁死原因，但属于未生效的预算维度）。

### R3 旧的「重启 + 定时重启」根本未执行（P1）

turn 7 只在最后两步写入 `restart-dsh.ps1` 并做校验；从未调用 taskkill/Start-Process/schtasks 注册真实任务；`$DSH_HOME/cairnline/logs/restart.log` 不存在。DryRun 报 `Cannot bind argument to parameter 'Path' because it is null`：PTC/cua 子进程没有继承 `USERPROFILE`，脚本 `Join-Path $env:USERPROFILE ...` 得到 null。PID 21408 自 12-19 16:12:03 一直未重启，进一步证实没有发生真实重启。

## 5. 修复内容（仓库 `<repo>`，未提交 git）

| 文件 | 修改 |
|---|---|
| `src/runtime/dsh-tool-exposure.js` | 重写为 fail-open **deny-list**；目录=host view ∪ agent.ctx view 的**累积并集**（只增不减，防自身限制造成目录抖动）；监听 `tools/change` 刷新，晚注册工具一旦被观察到才隐藏；activate 后仅重算 deny；错误只记录不抛出破坏宿主 |
| `src/config.js` | 默认 tokensIn 100,000,000 / tokensOut 2,000,000；新增 `budget.auxiliaryPurposes:['*']`、`budget.auxiliaryLimit`（默认同 defaultLimit，可单独调小）；`cua_run_code` 加入 DEFAULT_CORE_TOOLS；版本 0.1.1-alpha.0 |
| `src/index.js` | purpose 路由：非 conversation 走 `<session>:aux` 独立账户并按 auxiliaryLimit 开账；`cairnline_budget` 同时显示已存在的 aux 账户与恢复提示；错误消息带账户与 `scripts/budget-admin.mjs` 指引；**移除 tools/pre-execute 的预算拒绝**（预算只在真正花钱的 llm/stream 执行）；保留策略/审批逻辑 |
| `scripts/budget-admin.mjs` | 新增人工恢复 CLI：`list` / `status` / `raise`（--session 或 --account，支持 --aux、--tokens-in/out、--tool-calls、--cost-micros、--reason）；仅追加 `budget.limit_changed`，不擦除审计；要求先卸载 Cairnline/停 DSH 再 reload |
| `scripts/restart-dsh.ps1` | 纯 ASCII+CRLF；USERPROFILE/APPDATA/DSH_HOME 多级回退；写日志含异常栈；新增 `-RemoveProfileOverrideMarker` 仅在真实重启杀掉旧进程后、启动新进程前移除应急覆盖；DryRun 不改任何状态 |
| `scripts/register-scheduled-restart.ps1` | 新增：以当前交互用户注册一次性 Scheduled Task 执行 restart-dsh.ps1，任务自删 |
| `tests/plugin.test.js` | 更新为 deny-list 断言；新增 3 个回归用例：热重载残缺目录 fail-open + tools/change 刷新、agent-scoped 目录合并、aux 分账不消耗主预算；原 cap 用例扩充验证预算耗尽后 tools/pre-execute 仍放行 |
| `CHANGELOG.md` / `docs/DETAIL.md` | 记录新默认值、辅助账户、恢复 CLI、渐进披露不变量 |

已回滚 `scripts/eval.mjs` 生成的两份仅时间戳变化的报告，避免把计时噪声混入修复 diff。

## 6. 离线修复动作与备份

快照 id：`20261220-cairnline-repair` → `%DSH_HOME%\state\20261220-cairnline-repair\`

- `files/`：live web profile 的 package.json、cordis.patch.yml、pnpm-lock.yaml、pnpm-workspace.yaml（原 SHA256 在 manifest.json）。
- `ledger/`：追加限额前复制的 events.jsonl 与 ledger.sqlite（25c32519bbb1… / 89a2318c7645…）。
- `restart-dsh.ps1.before`：旧草稿。
- 修改时插件已被用户从 bundles 移除，账本无并发写者；SQLite 是派生投影，重启时以 JSONL 真源重放。

用修复后的 CLI 追加的审计事件（reason/actor=operator）：

| 账户 | 调整前 tokensIn/tokensOut 限额 | 调整后 | 调整时已结算 |
|---|---|---|---|
| session:session-916cc06c-… | 5,000,000 / 1,000,000 | 100,000,000 / 2,000,000 | 4,873,410 / 14,384 |
| session:session-62a8c583-… | 5,000,000 / 1,000,000 | 100,000,000 / 2,000,000 | 4,188,798 / 68,925 |

旧 916 账户 pressure 由 97.5% 降到 4.9%，修复会话由 83.8% 降到 4.2%。`916:aux` 等辅助账户首次调用时由新代码自动开立（同 100M 包络，后续可单独调小）。

## 7. 验证记录（截至重启前）

- `node scripts/check.mjs`：exit 0，24 个 JS 模块/清单通过。
- `node --test`（Node v26.15.0）：**35 tests / 35 pass / 0 fail**（原 32 + 3 回归）。
- `node scripts/eval.mjs`：11/11 fixtures PASS（随后恢复仅时间戳变化的报告文件）。
- `check-windows-script.ps1`：`restart-dsh.ps1`、`register-scheduled-restart.ps1` 均纯 ASCII、全 CRLF、PowerShell 语法解析通过。
- `restart-dsh.ps1 -DryRun -RestartOnlyIfRunning`：exit 0，日志证明能正确发现 dsh web PID 21408，且 DryRun 下 patch 未变。
- Task Scheduler 探针：注册→8 秒后运行→marker 写入→LastTaskResult=0→注销，全通过。
- 修复后的 CLI 实跑：list/status/raise 均 exit 0，账本重放后限额持久化。期间修复过 CLI 两处自身缺陷（cua/PTC 无 USERPROFILE 时默认数据目录回退 os.homedir；kebab-case 选项读取错误），均已在最终版本修正并实测。
- 应急覆盖下重新挂载 bundle 后热重载成功，`cairnline_budget` 返回新限额；此时尚未解除覆盖，故不视为 progressive/budget 新逻辑的 live 验证。

## 8. 已知残留与后续

- 真实模型下的新逻辑 live 验证依赖下方定时重启；重启后先确认工具面恢复 ≥115、旧会话 916 可继续、无新增 `reserve_denied`。
- auto-review 仍然是实打实的额外 token 成本，只是不再挤占主预算；不需要时建议把会话权限从 auto 切回普通模式。
- `costMicros` 仍需运营商按实际路由填价格表，否则该桶不设防。
- M1 仍是会话级累计预算，不是滚动窗口；调限/重置仍是显式人工操作（有意避免模型自行提额）。
- 代码修改未 commit/push（遵循本仓库不擅自提交的约定）；未发布 npm。

## 9. 回滚

- 代码：`git stash push` 或 `git checkout -- src tests docs/DETAIL.md CHANGELOG.md package.json`，并删除新增的 3 个 scripts/*.mjs|ps1；未提交状态可直接丢弃。
- live 配置：从快照 `files/` 取回 `package.json`（原本不含 cairnline bundle）、`cordis.patch.yml`（原本不含应急块）；如需退回旧账本，可用快照 `ledger/events.jsonl` 覆盖（会丢失此后追加的限额事件，不推荐，除非保留新事件）。
- 不建议恢复旧版 `0.1.0-alpha.0` 的 progressive 默认开启；若必须用旧版，请在 live patch 永久设 `progressiveTools:false`。

## 10. 执行记录（定时重启）

- 重启前最终复验：`node scripts/check.mjs` exit 0；`node --test` exit 0（35/35）。
- 注册的一次性重启任务：`Cairnline-DshRepair-20261220-002119`，触发时间 **2026-12-20 00:23:50**，以 `<operator>` 交互身份运行；动作是调用加固后的 `restart-dsh.ps1 -Profile web -RestartOnlyIfRunning -SelfDeleteTask <自身> -RemoveProfileOverrideMarker "# cairnline repair 20261220"`。
- 注册的启动后健康检查任务：`Cairnline-HealthCheck-20261220-002119`，触发时间 **2026-12-20 00:24:37**；脚本 `$DSH_HOME/state/20261220-cairnline-repair/post-restart-health.ps1` 等待新 dsh PID、检查端口 3080、HTTP 状态、profile bundle/应急标记清除、进程存活，并把结果追加到 `$DSH_HOME/cairnline/logs/repair-health.log`。
- 设计行为：任务在 00:23:50 杀掉旧 PID 21408 的进程树 → 在旧进程已退出后由 restart 脚本移除 profile 应急覆盖 → 用 Node v26.15.0 启动加载**新代码**的 `dsh web`；健康检查独立于 dsh 进程运行，因此即使新进程启动失败也会留下日志。
- 重启完成后的 live 工具面/旧会话恢复情况属于重启后验证：请看 `$DSH_HOME/cairnline/logs/repair-health.log`、`restart.log`，并在 UI 打开旧会话 `916cc06c…` 发一条消息确认。若健康检查失败，按第 9 节回滚或直接以 `dsh --profile web` 手动查看 stdout/stderr。
