# ADR-0021：自动工具→EffectLedger 拦截与 attempt 会话绑定

> [English](0021-automatic-tool-effect-interception.en.md) | 中文

- 状态：Accepted
- 日期：2026-12-20
- 里程碑：M2 主体第六片（承接 ADR-0017/0019）

## 背景

ADR-0017 的 `runToolEffect` 需要工具体显式调用；ADR-0019 的 `DshSubagentWorkerAdapter` 在启动 activation 后也还不知道 childId 与 attempt 的对应关系，因此真实 DSH 工具调用无法自动关联到任务 attempt 的副作用账本。本 ADR 交付可插入 DSH `tools/execute` 环绕层的拦截器，以及 attempt→child session 绑定。

## 一、attempt 会话绑定（`src/mission/runtime.js`）

- 新增事件 `attempt.session_bound`：`bindAttemptSession(attemptId, sessionId, {at})` 校验 attempt 存在且 `active`，更新 `attempt.sessionId`（相同则无操作；持久化在新事件里，可重放）。
- 新增 `findActiveAttemptBySession(sessionId)`：扫描 `status==='active'` 且 `sessionId` 匹配的 attempt，返回深拷贝或 null。
- `DshSubagentWorkerAdapter`：`startActivation` 返回后、等待 result 之前，若调用方传入 `runtime` 与 `attempt`，自动执行 `runtime.bindAttemptSession(attempt.id, activation.childId)`；之后该 child session 的 DSH 工具调用可被拦截器归属到对应 mission/task/attempt。失败/提交后不再算 active，interceptor 自动跳过。

## 二、自动工具拦截器（`src/mission/tool-effect-interceptor.js`）

- `createToolEffectInterceptor({runtime, effects=runtime.effects, sideEffectForTool?, sessionIdForExec?, toolCallIdForExec?})` 返回 `async (exec, next) => result`，可直接用作 DSH `tools/execute` waterfall listener（exec 形状：`{name, arguments, callId, agent:{session:{id}}}`；next 返回 `{isError, value?, content?, error?}` 的 `ToolExecutionResult`）。
- 流程：
  1. 从 exec 解析 sessionId；无 session / 无 active attempt → 直接 `next()`；
  2. `sideEffectForTool(exec.name, exec, attempt)`（默认：已知只读工具集 read/glob/grep/web_search/web_fetch/skill/todo_write/cairnline_tool_search/cairnline_budget/cairnline_mission → `none`；其余保守为 `non-idempotent`）；`none` → 直接 next；调用方可用 classifier 将 write 等标为 `idempotent`；
  3. 调用 `effects.beginIntent({missionId,taskId,attemptId,tool,argsDigest:argsDigest(exec.arguments),sideEffect,toolCallId})` — **先写 intent 再 `next()`**；
  4. 若 beginIntent 返回 replayed：
     - 状态 `intent` 且 sideEffect=`idempotent`：允许继续（崩溃后的幂等重试，沿用同一 intent 记录）；
     - 状态 `unknown`：抛 `EFFECT_UNKNOWN`，不执行 next；
     - 状态 `intent` 且非幂等：抛 `EFFECT_UNRESOLVED`，不执行 next；
     - 已 committed/failed/compensated：抛 `EFFECT_REPLAYED`，不重复执行；
  5. `const result = await next()`：若 `result.isError === true` → `effects.fail(effect.id,{reason: result.error.message/code})`，原样返回 result；否则 `effects.commit(effect.id,{resultDigest:`sha256:${sha256Hex(stableStringify(result.value ?? result.content ?? result))}`})`，原样返回；
  6. next 抛错 → 若 effect 仍为 intent 则 `effects.fail(...)` 后原样抛错。
- 拦截器不改写参数/结果；不吞工具错误；不承诺 exactly-once（只保证 intent-first、成功/失败记录、未知/已提交重放拒绝、可补偿）。
- **接线状态**：作为库级 helper 交付并已测试；尚未挂进 live 插件的 `tools/execute` listener（当前 live 插件没有 host-wide MissionRuntime 实例与 attempt 映射）。未来在 Mission Runtime 插件装配时，把 `createToolEffectInterceptor({runtime})` 注册为 `ctx.on('tools/execute', interceptor)` 即可；需要按 DSH `tools/execute` 文档确认 listener 签名/顺序。

## 三、证据

- `tests/tool-effect-interceptor.test.js`（4/4）：
  1. intent-before-next（在 next 内观察 effects 为 intent）、成功 commit/resultDigest、同 callId 重放 `EFFECT_REPLAYED` 且 next 不再执行；
  2. ToolExecutionResult.isError → failed 记录并原样返回；throw → failed 并重抛；预置 unknown → `EFFECT_UNKNOWN`；预置未决非幂等 intent → `EFFECT_UNRESOLVED`；后两者 next 不执行；
  3. 非 mission session、只读工具、已提交 attempt 不记录/不拦截；非 active attempt 绑定抛 `ATTEMPT_NOT_ACTIVE`；
  4. `DshSubagentWorkerAdapter` 自动绑定 childId='child-77'，interceptor 从 child session 路由 write effect 到该 attempt；re-bind 到 child-88 后旧 session 不再 active，新 session 解析到同一 attempt。
- `evals/suites/m2-tool-effects.mjs` → `evals/reports/m2-tool-effects.{json,md}`（4/4）。
- 全仓库测试 **75/75**（原 71 + 本 ADR 4）；其它 eval 套件保持通过。

## 四、明确未实现 / 后续

- **live 插件 `tools/execute` 接线**：需要插件宿主创建/暴露 MissionRuntime，并在 `ctx.on('tools/execute', ...)` 注册拦截器；当前只交付库级拦截器与测试，不宣称 live 自动记账已生效。
- 真实 DSH 宿主集成测试（真实 `ctx.subagents`/工具流水线）、ACP/CLI/容器 adapter；
- evaluator 预算子账户保护、artifact 引用钉住/自动 GC、后台自动调度循环、并行 DAG、合并队列、HITL；
- EffectLedger 没有引用图/GC；`EFFECT_REPLAYED` 时未缓存工具结果，调用方需处理重放错误或使用幂等工具。
