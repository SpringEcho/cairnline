# ADR-0029：结构化 Compaction 摘要后端（确定性、预算受限）

> [English](0029-structured-compaction-digest.en.md) | 中文

- 状态：Accepted
- 日期：2026-12-20
- 里程碑：M2 主体第十四片（M2 交付项：结构化 compaction 后端）

## 背景

DESIGN §9.5 要求结构化 compaction 产物包含：结构化交接（目标、约束、已完成、未决、决策及理由、文件/命令状态、下一步、陷阱）+ 机器派生事实（工作区 diff、测试结果、任务板、预算余额）+ 证据引用（seq、工件哈希），并保留近期尾部逐字不变。此前只有 token 校准与 Handoff 文本，没有结构化、可预算化的 compaction 摘要。

## 实现（`src/mission/structured-compactor.js`）

- `buildStructuredCompaction(input)`：确定性（同输入同输出）、不调用 LLM、不修改 session。
  - 输入：`mission`、`tasks`、`attempts`、`evaluations`、`tailMessages`、`keepTail`、`maxTokens`、可选交接字段（`constraints`/`decisions`/`filesAndCommands`/`nextSteps`/`pitfalls`）、`workspace`/`tests`/`budget` 机器事实、`evidenceRefs`/`artifacts`。
  - 输出：`summary`（`[Structured compaction]` 纯文本）、`includedSections`/`omittedSections`/`sections`、`evidenceRefs`、`retainedTail`、`tokensBefore`/`tokensAfter`/`savedTokens`、`maxTokens`、`keepTail`、`overBudget`、`stablePrefix`、`volatileSuffix`。
  - 结构化段落顺序固定：Goal → Mission state → Constraints → Completed → Pending → Decisions and reasons → Files and command status → Machine-derived facts → Evidence references → Next steps → Pitfalls → Recent tail (verbatim)。
  - **机器派生事实**：`tasks: id:status@attemptCount,...`、attempts（id/task/epoch/status/worker）、evaluations（task/attempt/verdict/reason）、evidence 数量；可选 workspace/tests/budget 文本。
  - **证据引用**：从 evaluations[].evidence（`hash` 或 `ref`）与显式 `evidenceRefs`/`artifacts` 收集、去重；不丢失。
  - **尾部保留**：只取最后 `keepTail` 条完整消息（`role: content`，多模态块取 text）逐字保留；`keepTail=0` 省略 tail 段。
  - **预算**：用 `cjkAwareCount` 估算。强制保留 header、Goal、Mission state、Machine-derived facts、Evidence references 与尾部；其余段落整段加入直到超 `maxTokens`，超出则列入 `omittedSections`。若强制内容本身超预算，`overBudget=true` 诚实报告（尾部不被截断）；`tokensBefore` 以 goal+tail+files/commands 原文估算，`savedTokens = max(0, before-after)`。
  - `stablePrefix` 仅含 header+Goal+Mission state（稳定前缀）；`volatileSuffix` 为尾部原文，供缓存/编译器把易变内容后置。
- `buildMissionCompaction(runtime, missionId, options)`：从 `MissionRuntime.getState` 取 mission/tasks/attempts/evaluations 生成摘要；mission 不存在返回 null；不修改 mission revision。
- 自 `src/index.js` 导出两个函数。

## 证据

- `tests/structured-compactor.test.js`（4/4）：结构化段落/机器事实/证据去重/确定性/尾部逐字；maxTokens=140 时省略巨大 `files`/`nextSteps` 而保留 facts/evidence/tail（tokensAfter=92，saved=1585）；keepTail 只取最新完整消息与 0 省略；runtime 集成取到 completed 状态、done task、pass evaluation、evidence=sha256:feed，revision 不变、missing 返回 null。
- `evals/suites/m2-structured-compaction.mjs` → `evals/reports/m2-structured-compaction.{json,md}`（4/4）。
- 全仓库测试 **101/101**（原 97 + 本 ADR 4）；其它 eval 套件保持通过。

## 明确未实现 / 后续

- 本 ADR 提供的是**摘要生成器/后端核心**，尚未作为 DSH `CompactionEngine` 服务替换 `compaction-basic` 注册到真实 DSH 宿主（需接入 `ctx.compaction` 的 `compactIfNeeded`/`compactNow`/`compactRegion`、事务锁与 checkpoint 消息替换，仍需真实宿主集成测试）；
- 当前摘要为确定性机器派生+传入字段，不含 LLM 撰写的自由摘要；模型侧交接字段由调用方（worker/evaluator handoff/structured output）提供；
- 未自动从 session seq 查询取回被压缩原文（由未来会话查询/DSH 集成提供）；基础看板见 ADR-0030；真实宿主强杀恢复端到端仍待做。
