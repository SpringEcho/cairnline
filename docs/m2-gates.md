# M2 门禁状态（ADR-0010，历史切片记录）

> **模型自述（外部不信任）**：本页的状态、验收与“已完成/PASS”结论是我（模型）的第一人称自述，不是独立外部审计结论。外部读者不应直接信任这些自述；请以 git 提交、CI 运行日志、可复现命令及原始报告为准。

> 当前总状态：M2 已在 `0.2.0-alpha.0` 按声明范围收口，M3 已条件收口并进入 M4 `0.4.0-alpha.0`（见 [m3-acceptance.md](m3-acceptance.md)、[m4-gates.md](m4-gates.md)）。下方“仍未实现/待做”是各 ADR 当时状态，后续切片已陆续补齐。

> 更新：2026-12-20。**G1–G4 四项 M2 门禁均已通过（各自范围与限制见下）；M2 主体 Mission Runtime 第一片已完成（ADR-0016）。** 本页只记录可复现的证据与范围，不用“在做”代替“已验收”。

| 门禁 | 状态 | 现有证据 | 距离通过还差什么 |
|---|---|---|---|
| **G1 技能目录渐进披露** | **通过（A 口径，ADR-0013 确认）** | 实现与证据：prepend `agent/pre-step` 压缩 `skill-catalog` 模型可见文本（名称 + 96 字短描述；`source.entries`/digest 与内置按需 `skill` 加载器不变）。隔离 DSH 0.3.0-rc.2 headless + 6 个中英长描述 seeded skills（实际 7 个含 bundled）：目录 **1150 → 396** 估算 token（−65.6%），mock `skill(name=data-pipeline)` 正文 marker 加载成功且 `isError=false` | 自动 top-k 检索过滤**按所有者决定不在本期**，列入未来版本改进；当前全量名称 + 短描述、模型按需加载 |
| **G2 精确 tokenizer + ≤3% 误差** | **通过（A 口径：平均绝对误差 ≤3%，ADR-0013 确认）** | 1) 原始估算：`evals/reports/estimator-error.json` conversation +4.99% 聚合 / 5.16% 平均绝对，auto-review +13.51% / 13.56%。2) ADR-0012 `AdaptiveCalibration`：按 `purpose|route` 维护最近 40 次 `actual/raw` 比值中位数（minSamples 3，clamp 0.5–2.0），只持久化比例数字；`budget.reserved.tokensIn` 记校准后估算。3) 严格在线回放 `evals/reports/calibration-validation.json`：**conversation n=195（评估 192）5.06% → 0.77%；auto-review n=16（评估 13）11.91% → 1.92%**；最大单次离群 9.33% / 3.53%；session-title n=1 不足不评估 | 均值口径已达标；最大单次离群误差记录为已知限制，不阻塞。**精确 tokenizer 适配器（选项 C）放未来版本**，不属于本期要求 |
| **G3 真实 A/B 基线（含长会话 + auto-review）** | **通过（真实 A/B + 官方货币成本 + 崩溃一致性恢复 3/3 + 安全拒绝 4/4；ADR-0015）** | `evals/reports/g3-real-ab.{json,md}`（ADR-0013）：单独官方 API key 授权下使用 DeepSeek 官方 API + auto-review（`--permission-mode auto --approval-policy never`），隔离临时 `DSH_HOME`，本地回环代理统计每次请求 usage（不存 prompt/header/key）。**长会话**：2.25M 字符语料，最大单请求 **446,873**（vanilla）/ **445,862**（Cairnline）输入 token；两边 `write` 成功、`g3-result.txt=G3_OK`、exit 0、3 次 API 请求；总输入 1,335,876 vs 1,333,779。**大 MCP 目录**（80 个合成只读工具经 dsh-mcp-client）：常驻工具 **107 → 22**、估算 schema token **14,929 → 4,360（−70.8%）**、总输入 **36,780 → 13,798（−62.5%）**，两边 G3_OK。完成 2/2、假完成 0、人工干预 0；Cairnline ledger 与代理 usage 一致。**货币成本**（ADR-0014，`evals/reports/g3-cost.{json,md}`，官方 CNY 价目表，报告时间周日→offPeak）：longContext ¥0.566129 / ¥0.566139；mcpCatalog ¥0.003598 / ¥0.003172；正式合计 **¥1.139038 CNY**（vanilla ¥0.569727、Cairnline ¥0.569311）。**恢复率**（`evals/reports/g3-recovery.{json,md}`，3/3 = 100%）：orphan reserved 重建/释放/重试、settled 重放不重不漏、mission+session+aux orphan 上卷恢复并重新拒绝超限。**安全拒绝**（`evals/reports/g3-security.{json,md}`，4/4 正确、false allow 0）：SSRF metadata、loopback/file/DNS-private、显式 deny 规则+allow 对照、ask 不静默放行 | 已知限制：恢复率是账本/会话/mission 预留在进程死亡后从 JSONL 重建的崩溃一致性，不是完整 Mission Runtime 任务 checkpoint/恢复引擎；每夹具每变体仅 1 次运行、合成语料/合成 MCP 服务器——是可复现基线而非统计基准；不再引用 mock 结果作为 G3 |
| **G4 成本账 + mission 父账户** | **通过（官方价目表 + G3 成本报告 + mission 父账户接入；ADR-0014/0015）** | ADR-0014：`PriceTable` 支持官方 CNY 峰谷/缓存命中未命中定价；默认内置 `deepseek-official/deepseek-flash` 与 `deepseek-v4-pro` 官方价格（时段：北京时间周一至五 09–12/14–18 为高峰，其余含周末为空闲；`budget.pricing.holidays` 可配法定节假日）；`costMicros` 默认 micro-CNY，budget 工具显示币种；`scripts/cost-report.mjs` 已产出 `g3-cost` 报告。ADR-0015：账本新增可重放审计事件 `account.reparented`；`MissionBudgetCoordinator` 持久化 `missions.json` 会话→mission 绑定；`cairnline_mission` 工具（create/bind/limits/status）与插件 `llm/stream` 自动查找绑定：`mission:<id>:total` 统一覆盖执行/评估/会话/aux，默认不限额、显式 limits 在 enforce 模式沿祖先链生效；重启后绑定仍解析。**`wallMs` 明确仅展示、不进入预留硬拦截**（窗口从账户创建起算；任务墙钟截止归 Mission Runtime 调度器） | 完整 Mission Runtime（持久任务状态机、评估器、任务级恢复编排）仍属 M2 后续主体，不属于本 G4 账本/成本门禁；`missions.json` 当前只保存绑定关系，不保存任务业务状态 |

## 本轮新增的可复现工具

| 命令 | 作用 | 是否触碰 live profile |
|---|---|---|
| `node scripts/eval.mjs --suite evals/suites/m2-gates.mjs` | 4 个确定性 M2 回归夹具；写 `evals/reports/m2-gates.{json,md}` | 否，纯内存账本 |
| `node scripts/estimate-error.mjs --out evals/reports/estimator-error.json` | 只读聚合 live 账本中估算 vs 提供方实际输入 token 误差；只输出聚合值 | 否，只读账本 JSONL |
| `node scripts/ab-smoke.mjs` | 在 OS 临时目录创建隔离 `DSH_HOME` 与两个 headless profile，loopback mock LLM 跑 vanilla DSH 与 Cairnline 并比较首个请求工具面；结束清理（符号链接安全） | 否，`DSH_HOME` 强制为临时目录；需要本机已安装 DSH（可用 `DSH_INSTALL_DIR` 指定） |
| `node scripts/validate-calibration.mjs --out evals/reports/calibration-validation.json` | 只读账本，严格在线回放自适应 token 校准误差（window 40 / minSamples 3） | 否，只读账本 JSONL |
| `node scripts/cost-report.mjs` | 读取 `g3-real-ab.json` 中捕获的 token 用量，用官方 CNY 峰谷价目表生成 `g3-cost.{json,md}`（当前报告时间周日为 offPeak） | 否，只读本地报告并写成本报告 |
| `node scripts/eval.mjs --suite evals/suites/g3-recovery.mjs` | 3 个崩溃一致性夹具（进程死亡后从 JSONL 重建、orphan 释放、mission/aux 上卷）；写 `g3-recovery.{json,md}` | 否，纯临时账本 |
| `node scripts/eval.mjs --suite evals/suites/g3-security.mjs` | 4 个安全拒绝夹具（SSRF/策略 deny/ask 不静默放行）；写 `g3-security.{json,md}` | 否，纯内存策略引擎 |
| `node scripts/eval.mjs --suite evals/suites/m2-mission.mjs` | 4 个 Mission Runtime 夹具（DAG/重试、CAS/证据、崩溃恢复/围栏、mission 预算信封）；写 `m2-mission.{json,md}` | 否，临时 JSONL/内存 |

## G3 真实 A/B 已完成（ADR-0013）

项目所有者授权单独官方 API key 后，已用隔离 `DSH_HOME` + `@deepseek-ai/dsh-experimental-auto-review` 完成真实 provider A/B：长会话夹具（2.25M 字符语料，最大请求 446,873/445,862 输入 token）与大 MCP 目录夹具（80 个合成只读工具，常驻工具 107→22），两份变体均完成 `G3_OK`。报告与限制见 `evals/reports/g3-real-ab.{json,md}`；官方价目表下的正式成本见 `evals/reports/g3-cost.{json,md}`。API key 未进入仓库/报告/日志并已删除临时文件。**恢复率与安全拒绝夹具已补齐（ADR-0015）**：`g3-recovery` 3/3 通过（账本/会话/mission 崩溃一致性），`g3-security` 4/4 通过（SSRF/deny/ask 不静默放行）。G3 按 M2 门禁范围通过；范围限制见上表。

## M2 主体：Mission Runtime 第一片（ADR-0016）

- `src/mission/runtime.js` 的 `MissionRuntime` 已实现并导出：JSONL 事件溯源的单写者 Mission/Task/Attempt 状态机；`expectedRevision` CAS；Plan DAG 校验与依赖就绪；attempt `epoch` 围栏与租约/心跳；`submitAttempt` 保存 output/checkpoint/handoff；`recordEvaluation`（pass 必须有含 hash 的 evidence；fail 在 maxAttempts 内自动重试、耗尽后 mission failed）；全部任务 done 且通过评估后 mission verifying→completed；取消传播；`recoverOrphans` 从日志恢复并回收过期租约。
- 与 G4 打通：构造传入 `MissionBudgetCoordinator` 时，`createMission` 打开 `mission:<id>:total`；带 sessionId 的 `claimTask` 把执行会话绑定到 mission 信封。
- 证据：`tests/mission.test.js` 6/6；`evals/suites/m2-mission.mjs` 4/4，报告 `evals/reports/m2-mission.{json,md}`；仓库测试 54/54。
- **仍是第一片**：尚未调用真实 DSH worker/评估节点；Effect Ledger、handoff 上下文重建、checkpoint/artifact hash 校验、独立评估子账户预算保护、自动调度循环、合并队列/容器隔离/HITL 尚未实现（详见 ADR-0016）。

## M2 主体第二片：Effect Ledger 与 MissionDriver（ADR-0017）

- `src/mission/effect-ledger.js`：事件溯源（共享 Mission JSONL 日志）的 `EffectLedger`：`intent → committed | failed → unknown → compensated`；`beginIntent` 幂等键（attemptId+tool+toolCallId/args digest）；`runToolEffect` 先 intent 后执行，已 committed 的幂等键不重复执行，失败写 failed，unknown 抛 `EFFECT_UNKNOWN` 拒绝自动重试；`handleOrphanedAttempt`：非幂等未决 intent 标 unknown，幂等/无副作用保持可重试，committed 不变；不承诺 exactly-once。
- `src/mission/runtime.js`：默认持有共享日志的 `effects`；`recoverOrphans` 对账 orphan 的 effect 并返回摘要；新增 `failAttempt`（worker 自身失败，transient 在 maxAttempts 内重试、permanent 终止）。
- `src/mission/driver.js`：`MissionDriver.runUntilIdle` + 可插拔 `FunctionWorkerAdapter`/`FunctionEvaluator`：claim ready task → worker.run（可调用 runToolEffect）→ submit → evaluator.evaluate → recordEvaluation；worker 抛错 failAttempt（transient/permanent），evaluator 抛错记 failed 评估并有限重试；返回 steps/retries/workerErrors/evaluatorErrors/trace 等统计。
- 证据：`tests/effects-driver.test.js` 6/6；`evals/suites/m2-effects-driver.mjs` 4/4 → `evals/reports/m2-effects-driver.{json,md}`；全仓库测试 60/60。
- **仍是进程内适配器**：真实 DSH subagent/ACP/CLI worker 适配器、工具调用自动写入 EffectLedger、独立评估子账户预算保护、artifact/checkpoint 校验、handoff 上下文重建、自动后台调度、合并队列/容器/HITL 尚未实现（详见 ADR-0017）。

## M2 主体第三片：ArtifactStore 与结构化 Handoff（ADR-0018）

- `src/mission/artifacts.js`：`ArtifactStore` 按 sha256 内容寻址存放工件（`<dir>/sha256/<hex>` + `meta/<hex>.json`），原子写入、去重、`get/verify/has/list`；`sha256:<hex>` 引用，recompute hash 检测篡改。
- `src/mission/runtime.js`：可选 `artifacts` 配置；`submitAttempt` 前校验 checkpoint（必须对象、`sessionSeq` 非负整数、`artifactRefs` 均存在且哈希匹配，否则 `CHECKPOINT_CORRUPT` 且不改状态）；`recordEvaluation` 的 pass evidence 若配置了 store 则校验 artifact 存在/哈希匹配（否则 `EVIDENCE_NOT_FOUND` 且任务保持 submitted）。
- `src/mission/handoff.js`：`buildHandoff` 从上一 Attempt 输出/checkpoint/handoff 字段与 evaluation 历史生成 schemaVersion 1 简报（done/remaining/decisions/nextSteps/pitfalls/failure/evidenceRefs/output/checkpoint）；`formatHandoff` 渲染紧凑 Markdown；`MissionRuntime.buildHandoffForTask` 只读查询；`MissionDriver` 在 claim **之前**取 handoff 并传给 retry worker（首次为 null）。
- 证据：`tests/handoff-artifacts.test.js` 4/4；`evals/suites/m2-handoff-artifacts.mjs` 4/4 → `evals/reports/m2-handoff-artifacts.{json,md}`；全仓库测试 64/64。
- **仍未实现**：workspaceCommit 的真实 git 可达性校验；真实 DSH/ACP/CLI worker/evaluator 适配器；自动工具调用→EffectLedger 拦截；独立评估子账户预算保护；工件配额/保留期/加密/GC；后台自动调度、合并队列/容器/HITL（详见 ADR-0018）。

## M2 主体第四片：DSH Subagent 适配器（ADR-0019）

- `src/mission/dsh-subagent-adapter.js`：`DshSubagentWorkerAdapter` / `DshSubagentEvaluator` 基于 DSH `ctx.subagents.startActivation`（服务与 parent agent 注入，无 `@deepseek-ai/*` 运行时导入依赖）。Worker 默认 prompt 带 task+handoff，调用 `{provider:'spawn', delivery:'caller', label, prompt, parent}`，解析 `{output,structured?,diagnostic?,stopReason}`，结构化 output/checkpoint/handoff 归一化，文本块拼接回退，非 completed 抛 `SUBAGENT_FAILED`，`finally` 始终 dispose。Evaluator 要求 JSON verdict，优先 structured、其次解析 fenced/文本 JSON；pass 无 evidence 时用 ArtifactStore 存真实 artifact（或合成 sha256 evidence）；invalid verdict 抛 `INVALID_EVALUATION`；同样 dispose。
- 与 MissionDriver/MissionRuntime：可直接传入两个适配器运行；重试 worker prompt 收到上一 attempt 的结构化 handoff；evaluator 合成 evidence 通过 ArtifactStore 校验。
- 证据：`tests/dsh-subagent-adapter.test.js` 4/4；`evals/suites/m2-dsh-adapters.mjs` 4/4 → `evals/reports/m2-dsh-adapters.{json,md}`；全仓库测试 68/68。
- **测试范围**：使用 `FakeSubagents` 模拟 DSH 文档化 activation 形状；尚未在真实 DSH 宿主用实 `ctx.subagents` 集成运行；child session 尚未自动绑定 mission 预算信封；ACP/CLI/容器 adapter、自动工具→effect、评估预算保护、git 校验、配额/GC、后台调度、合并队列/HITL 未实现（详见 ADR-0019）。

## M2 主体第五片：Workspace Git 校验与 Artifact GC（ADR-0020）

- `src/mission/workspace.js`：`verifyGitCommit(dir,commit)` 用 `git -C dir cat-file -e <commit>^{commit}`（argv 数组、拒绝以 `-` 开头或含空白的 commitish、5s 超时、无网络）验证 commit 对象真实存在；`resolveGitHead`；`workspaceVerifier(dir)`。MissionRuntime 可选 `workspaceDir` 或自定义 `workspaceVerifier`；`submitAttempt` 前若 checkpoint.workspaceCommit 非空则必须验证通过，否则 `CHECKPOINT_CORRUPT` 且不改状态；未配置时保持旧行为。
- `ArtifactStore`：`stats()`、`delete(ref)`、`gc({maxAgeMs,maxBytes,now,dryRun})`；先按年龄（严格大于）再按最旧优先裁到 maxBytes；dryRun 不删除；构造可配默认 maxAgeMs/maxBytes。**无引用图，调用方需保证不 GC 在用工件**。
- 证据：`tests/workspace-gc.test.js` 3/3（真实临时 git 仓库、无效/注入拒绝、MissionRuntime 校验、GC dry-run/年龄/配额/delete 幂等）；`evals/suites/m2-workspace-gc.mjs` 4/4 → `evals/reports/m2-workspace-gc.{json,md}`；全仓库测试 71/71。
- **仍未实现**：引用钉住/自动 GC/配额预警/压缩加密；workspace 与文件状态 diff 对应校验；child session 预算自动绑定、自动工具→effect、评估预算保护、真实 DSH 宿主集成、ACP/CLI/容器 adapter、后台调度、合并队列/HITL（详见 ADR-0020）。

## M2 主体第六片：自动工具→EffectLedger 拦截（ADR-0021）

- `src/mission/tool-effect-interceptor.js`：`createToolEffectInterceptor({runtime})` 可作为 DSH `tools/execute` 环绕层：按 exec sessionId 查 `runtime.findActiveAttemptBySession`，命中 active attempt 后先 `beginIntent` 再 `next()`；`isError:true` 结果写 failed 原样返回、抛错写 failed 原样重抛、成功写 committed + resultDigest；已 committed/unknown/未决非幂等重放分别抛 `EFFECT_REPLAYED`/`EFFECT_UNKNOWN`/`EFFECT_UNRESOLVED`，不重复执行；默认只读工具集为 none，其余保守 non-idempotent（classifier 可配）。`none`/非 mission session/无 active attempt 直接放行不记录。
- `MissionRuntime`：新增 `attempt.session_bound` 事件、`bindAttemptSession(attemptId, sessionId)`、`findActiveAttemptBySession`；`DshSubagentWorkerAdapter` 在 startActivation 后自动把 `activation.childId` 绑定到当前 attempt，后续 child session 工具调用可归属该 attempt。
- 证据：`tests/tool-effect-interceptor.test.js` 4/4；`evals/suites/m2-tool-effects.mjs` 4/4 → `evals/reports/m2-tool-effects.{json,md}`；全仓库测试 75/75。
- **未接线**：live 插件尚未创建 host-wide MissionRuntime 或注册 `tools/execute` listener，当前只交付库级拦截器与 DSH 子代理绑定；真实 DSH 工具流水线集成、ACP/CLI/容器 adapter、评估预算子账户、artifact 引用钉住/自动 GC、后台调度/合并队列/HITL 仍未实现（详见 ADR-0021）。

## M2 主体第七片：插件级 MissionRuntime 接线（ADR-0022）

- 插件 `apply` 创建 `MissionRuntime({file: dataDir/mission/events.jsonl, budgetCoordinator})`，日志与预算账本分离；reload 从同一 JSONL 回放恢复。
- `ctx.on('tools/execute', createToolEffectInterceptor({runtime: missionRuntime}))`：仅当调用 session 是 active attempt 的绑定会话时自动记录 effect（intent-before-next/commit/fail/重放拒绝）；普通未认领会话/只读工具直接放行。
- 新自有核心工具 `cairnline_workflow`：action `create/plan/arm/start/claim/submit/evaluate/status/cancel/recover/list`；`claim` 默认把调用 agent 的 sessionId 绑定到 attempt，后续该会话的工具调用自动进 EffectLedger；claim 同时把 session 绑定到 mission 预算信封。
- 证据：`tests/plugin.test.js` 15/15（新增 workflow + 自动 effect 集成用例）；`evals/suites/m2-workflow-plugin.mjs` 4/4 → `evals/reports/m2-workflow-plugin.{json,md}`；全仓库测试 76/76。
- **仍限测试环境**：使用 FakeCtx/FakeSubagents，未在真实 DSH 宿主实 provider 端到端实跑；评估器隔离/预算子账户、workflow 工具的权限策略、后台调度、并行 DAG、artifact pin/auto-GC、ACP/CLI/容器 adapter、合并队列/HITL 未实现（详见 ADR-0022）。

## M2 主体第八片：执行/评估角色子账户预算保护（ADR-0023）

- opt-in `budget.roleBudgets = {enabled:false, executionShare:0.85, evaluationShare:0.15}`（默认 disabled 保持旧行为）。启用且 mission 有显式 limits 时，`MissionBudgetCoordinator.createMission` 用 `splitLimits` 创建 `mission:<id>:execution`（默认 85%）与 `mission:<id>:evaluation`（默认 15%）子账户，均挂在 `mission:<id>:total` 下并持久化 roleBudgets/roleAccounts；`bindSession` 按 execution/evaluation 角色把 session 挂到对应子账户；mission total 仍是合计上界，execution 无法挪用 evaluation 份额。
- `MissionRuntime.createMission({limits})` 传 limits；`recordEvaluation(..., evaluatorSessionId)` 自动 `bindRoleSession('evaluation')`；`DshSubagentEvaluator` 自动把 activation childId 绑定为 evaluation 角色；`cairnline_workflow` create 接受 limits、evaluate 接受 evaluatorSessionId。
- 证据：`tests/mission-role-budgets.test.js` 3/3；`evals/suites/m2-role-budgets.mjs` 4/4 → `evals/reports/m2-role-budgets.{json,md}`（含插件 FakeCtx workflow 用例）；全仓库测试 79/79。
- **注意**：默认 `budget.mode: advisory` 下角色限额仍只记账不拦截，硬停需 `budget.mode: enforce`；评估预算耗尽自动 `blocked(evaluator-budget-exhausted)` 调度动作、评估器权限隔离、workflow 授权策略、artifact pin/auto-GC、后台调度/合并队列/HITL、真实 DSH 宿主 + 实 provider 端到端仍未实现（详见 ADR-0023）。

## M2 主体第九片：预算耗尽自动阻塞 Mission（ADR-0024）

- `MissionRuntime.blockMissionForBudget(missionId,{reason,details})`：running/paused/verifying → blocked，保存 blockedReason/blockedDetails，JSONL 持久化；终态/already-blocked 不覆盖；`resumeMission` 清空。
- 插件 `llm/stream` 在 `ledger.reserve` 失败时解析 mission/role（scopeAccountId 的 `mission:<id>:execution|evaluation` 或 coordinator 的 session 绑定），evaluation → `evaluator-budget-exhausted`，execution → `budget-exhausted`，记录 details 后仍抛原 `CAIRNLINE_BUDGET_EXHAUSTED`；钩子异常不掩盖原错误。修复 `llm/stream` 把已绑定 role child 的 session 拉回 mission total 的 bug。
- `cairnline_workflow` status 显示 blockedReason；新增 `resume` action；advisory 模式不阻塞（仍只记账）。
- 证据：`tests/budget-blocks-mission.test.js` 4/4；`evals/suites/m2-budget-blocks.mjs` 4/4 → `evals/reports/m2-budget-blocks.{json,md}`；全仓库测试 83/83。
- **仍未实现**：自动 unblock/重试调度（需人工/工作流 resume）、无 session 绑定的预算拒绝不阻塞、evaluator 权限隔离、workflow 授权策略、artifact pin/auto-GC、后台调度/合并队列/HITL、真实 DSH 宿主 + 实 provider 端到端（详见 ADR-0024）。

## M2 主体第十片：MissionSupervisor 调度 tick（ADR-0025）

- `src/mission/supervisor.js`：`MissionSupervisor({runtime,coordinator?,driver?,clock?,maxSteps?})`；`budgetRecovered(mission)` 仅对 blocked(budget-exhausted/evaluator-budget-exhausted) 且 details.scopeAccountId/bucket 有效、账户存在、bucket 无限或 remaining>0 时为真；`tick({worker?,evaluator?,now?,maxSteps?})` 先 recoverOrphans，再自动 resume 可恢复的预算 blocked mission，最后若给 worker+evaluator 则用 MissionDriver 驱动 running mission；永不解非预算 block/终态，也不自动提额。`start/stop` 可选定时器（unref，未由插件自动启动）。
- 修复 MissionDriver.recordEvaluation 两条路径未传 missionId 导致多 mission 同名 task id 串台的问题。
- 证据：`tests/mission-supervisor.test.js` 4/4；`evals/suites/m2-supervisor.mjs` 4/4 → `evals/reports/m2-supervisor.{json,md}`；全仓库测试 87/87。
- **未实现**：插件自动启动定时器/多实例单写者锁、自动提额/重试策略、evaluator 权限隔离、workflow 授权策略、artifact pin/auto-GC、并行 DAG、合并队列、HITL、ACP/CLI/容器 adapter、真实 DSH 宿主 + 实 provider 端到端（详见 ADR-0025）。

## M2 主体第十一片：cairnline_workflow 授权策略（ADR-0026）

- opt-in `mission.authorization = {enabled:false, operatorSessions:[], allowedRoles:{}}`（默认 disabled 保持兼容）。启用后按角色检查 `cairnline_workflow` action：绑定 execution 的 session 可 status/list/claim/submit，不可 evaluate/cancel/create/resume/recover；绑定 evaluation 的 session 可 status/list/evaluate，不可 claim/submit/cancel/create；未绑定 session 依据 operatorSessions 为 operator 或 guest（为空时未绑定即 operator；guest 仅 list/status）；`allowedRoles` 可按 action 覆盖。拒绝抛 `CAIRNLINE_WORKFLOW_FORBIDDEN` 且不触碰状态机。
- 新模块 `src/mission/workflow-authorization.js`（`authorizeWorkflowAction`/`assertWorkflowAuthorized`/`workflowCallerRole`/`DEFAULT_WORKFLOW_ACTION_ROLES`）；`workflowTool.execute` 顶部强制。
- 证据：`tests/workflow-authorization.test.js` 3/3；`evals/suites/m2-workflow-auth.mjs` 4/4 → `evals/reports/m2-workflow-auth.{json,md}`；全仓库测试 90/90。
- **注意**：operator 若用自己的 session claim 会被绑定为 execution，后续按 execution 权限；需要分开角色请用独立 worker sessionId 或 allowedRoles 覆盖。仍是配置级信任，不是用户认证；工具可见性隐藏、其它工具细粒度 ACL、evaluator 只读能力约束、artifact pin/auto-GC、并行 DAG/合并队列/HITL、ACP/CLI/容器 adapter、真实 DSH 宿主 + 实 provider 端到端未实现（详见 ADR-0026）。

## M2 主体第十二片：评估器只读工具隔离（ADR-0027）

- `mission.authorization.evaluationDeniedTools` 默认 `['write','edit','apply_patch','pwsh','bash','cua_run_code','cairnline_mission']`；仅在 authorization.enabled 时生效，可自定义/置空。
- `deniedToolsForAgent({agent,config,coordinator})` 只对绑定 evaluation 角色的 session 返回 deny 列表；operator/execution/guest/unbound 返回空。
- `DshToolExposure` 新增 `extraDenyForAgent`：角色 deny 可覆盖 core 与 Cairnline 自有工具（e.g. cairnline_mission），普通渐进披露仍豁免 core/own；`MissionBudgetCoordinator.onChange` 在 bindSession 后触发，插件将其接到 `exposure.refreshAll()`，绑定角色后立即重算 restriction。
- 证据：`tests/evaluator-isolation.test.js` 3/3；`evals/suites/m2-evaluator-isolation.mjs` 4/4 → `evals/reports/m2-evaluator-isolation.{json,md}`；全仓库测试 93/93。
- **注意**：仅 DSH 可见工具层 deny-list，不是 OS/容器只读沙箱；只对 evaluation 角色生效；未注册的工具（bash/edit 等）不会出现在 deny 集合；artifact pin/auto-GC、并行 DAG/合并队列/HITL、ACP/CLI/容器 adapter、真实 DSH 宿主 + 实 provider 端到端仍未实现（详见 ADR-0027）。

## M2 主体第十三片：ArtifactStore 引用钉住与 pin-aware GC（ADR-0028）

- 新增 `<dir>/pins.json` 持久化 pin 元数据（owner/reason/pinnedAt/expiresAt）；`pin`/`unpin`/`isPinned`/`pins` API；重载后保留。
- `delete` 对活跃 pin 返回 false（`force:true` 才删并清 pin）；`gc` 清理过期 pin、跳过活跃 pinned 工件（`skippedPinned`），年龄与字节配额只淘汰未 pinned 工件；字节配额统计包含 pinned 字节，pinned 超配额也不会被删；dry-run 正确计算含 pinned 的剩余字节。
- 证据：`tests/artifact-pins.test.js` 4/4；`evals/suites/m2-artifact-pins.mjs` 4/4 → `evals/reports/m2-artifact-pins.{json,md}`；全仓库测试 97/97。
- **注意**：尚未自动根据 MissionRuntime 活跃 checkpoint/evidence 设置或释放 pin，也未实现插件级自动定时 GC；结构化 compaction 后端、基础看板、真实 DSH 宿主 + 实 provider 强杀恢复端到端仍是 M2 收口缺口（详见 ADR-0028）。

## M2 主体第十四片：结构化 Compaction 摘要后端（ADR-0029）

- `src/mission/structured-compactor.js`：`buildStructuredCompaction` 生成确定性、预算受限摘要：结构化段落（Goal/Mission state/Constraints/Completed/Pending/Decisions/Files/Machine facts/Evidence refs/Next steps/Pitfalls/Recent tail）+ 机器派生事实 + 证据去重 + 最后 keepTail 条完整消息逐字保留；用 cjkAwareCount 计 token，超 maxTokens 时整段省略可选段落、保留强制事实/证据/尾部（`overBudget` 诚实报告）；`stablePrefix`/`volatileSuffix` 供缓存；`buildMissionCompaction(runtime,id,opts)` 从 MissionRuntime 收集状态且不改 mission。
- 证据：`tests/structured-compactor.test.js` 4/4；`evals/suites/m2-structured-compaction.mjs` 4/4 → `evals/reports/m2-structured-compaction.{json,md}`。
- **范围**：摘要生成器/后端核心，尚未注册为 DSH `CompactionEngine` 替换 `compaction-basic`；无 LLM 自由摘要；未接会话 seq 查询取回原文。

## M2 主体第十五片：基础看板（ADR-0030）

- `src/ui/dashboard.js`：`buildDashboardState`（missions/tasks/attempts/evaluations、ledger accounts、role bindings、counts）、`renderDashboardHtml`（服务端 HTML、5s meta refresh、无外部资源、escapeHtml 防注入）、`createDashboardServer`（localhost 只读 GET/HEAD：`/` HTML、`/api/state` JSON、404/405、no-store、close）；`scripts/dashboard.mjs --data-dir <dir> [--host] [--port]` 从 mission/ledger JSONL 重建并打印地址。
- 证据：`tests/mission-dashboard.test.js` 3/3；`evals/suites/m2-dashboard.mjs` 4/4 → `evals/reports/m2-dashboard.{json,md}`；全仓库测试 104/104。
- **范围**：独立本地只读服务/CLI，尚未嵌入 DSH Web client slot；无认证/写操作/事件推送；artifact 元数据/原始事件时间线未展示；真实 DSH 宿主 + 实 provider 强杀恢复端到端仍待做。

## M2 主体第十六片 / 收口：启动自动恢复 + 真实 Host 强杀恢复验收（ADR-0031）

- `mission.autoRecoverOnStart` 默认 true；插件 `apply` 构造 MissionRuntime 后立即 `recoverOrphans({now:Date.now()})`（仅过期租约；异常隔离；可配置 false 关闭）。
- `scripts/m2-recovery-smoke.mjs`：临时 DSH_HOME + headless profile + 真实 `dsh plugin add` 本地 bundle + 确定性回环 Messages provider；真实 `cairnline_workflow` create/plan/arm/start/claim(ttl 800ms) 后 SIGKILL Host #1；等待租约过期，Host #2 启动由插件自动回收 orphan，再真实工具调用 claim(epoch2)/submit/evaluate(pass+evidence)/status；结果 **PASS 9/9 checks**、mission events 13、falseCompletionRate=0、evidenceCount=1；报告 `evals/reports/m2-host-recovery.{json,md}`。
- 证据：`tests/startup-recovery.test.js` 2/2；全仓库测试 106/106；M2 验收报告 `docs/m2-acceptance.md`；版本升至 `0.2.0-alpha.0`。
- 遗留（不阻塞声明范围收口）：真实 Host smoke 用脚本化 provider 非真实 API；compaction 摘要未注册 DSH CompactionEngine seam、看板未嵌入 DSH Web slot；supervisor timer 不自动启动/无单写者锁；无自动提额/重试策略；M3 项（ACP/CLI/容器 adapter、并行 DAG、合并队列、HITL、容器隔离）仍待做。
