# ADR-0018：内容寻址工件库与结构化 Handoff（重试上下文重建）

> [English](0018-artifacts-and-structured-handoff.en.md) | 中文

- 状态：Accepted
- 日期：2026-12-20
- 里程碑：M2 主体第三片（承接 ADR-0016/0017）

## 背景

ADR-0016 的 MissionRuntime 会保存 checkpoint 对象并要求 pass evaluation 带含 hash 的 evidence，但尚未校验这些引用是否真实存在；ADR-0017 的 MissionDriver 重试时也没有把上一 Attempt 的结构化交接交给下一个 worker。本 ADR 交付内容寻址工件库、checkpoint/evidence 校验与结构化 Handoff，避免“引用了不存在的东西”或“重试从零开始”。

## 一、ArtifactStore（`src/mission/artifacts.js`）

- 内容寻址：`put(content,{mediaType})` 接受 Buffer/字符串/可 JSON 序列化对象；sha256 十六进制作为 blob 文件名，存放在 `<dir>/sha256/<hex>`，元数据 `<dir>/meta/<hex>.json`；相同内容去重；写入用临时文件 + rename 原子落盘。
- 引用格式：`sha256:<hex>`；`normalizeArtifactRef(ref)` 大小写不敏感并校验 hex；`get(ref)`、`verify(ref)`（重新读取字节并重算 sha256，能检测篡改）、`has(ref)`、`list()`（返回 ref/hex/size/mediaType/createdAt）。
- 只提供内容寻址与完整性校验；尚未实现保留期/容量配额/加密/压缩与 GC（后续）。

## 二、MissionRuntime 校验

构造时可传 `artifacts`（或 `artifactStore`）；未传时行为与 ADR-0016 完全一致（兼容现有只存 hash 字符串的测试/使用）。

- **Checkpoint 校验**（`submitAttempt` 之前，失败不写事件、attempt 保持 active）：
  - checkpoint 必须是对象；`sessionSeq` 若存在必须是非负整数；否则 `CHECKPOINT_CORRUPT`；
  - 若配置了 ArtifactStore 且 `checkpoint.artifactRefs` 是数组，每个 ref 必须 `verify(ref) === true`（存在且字节哈希匹配），否则 `CHECKPOINT_CORRUPT`。
- **Evidence 校验**（`recordEvaluation` 中，在写 `task.verifying`/`evaluation.recorded` 之前）：
  - 先执行 ADR-0016 的“pass 必须有非空 hash”检查（`EVIDENCE_REQUIRED`）；
  - 若配置了 ArtifactStore，再对每个 evidence.hash 执行 `verify`，不存在或哈希不匹配抛 `EVIDENCE_NOT_FOUND`（任务保持 submitted，可重新提交正确证据）。
- 仍然保存 output/checkpoint/handoff 于 attempt 事件；artifact 文件独立于 JSONL 日志。

## 三、结构化 Handoff（`src/mission/handoff.js`）

- `buildHandoff({mission,task,attempt,evaluations})` 生成 schemaVersion 1 的结构化简报：
  - `missionId/taskId/goal/fromAttemptId/fromEpoch/attemptStatus/exitReason`
  - `output`（上一 attempt 输出）、`checkpoint`
  - `done / remaining / decisions / nextSteps / pitfalls`（来自上一 attempt 的 `handoff` 对象里同名字段）
  - `failure`：该 attempt 最后一条 fail evaluation 的 `{attemptId, reason, evaluationId}`；pass 则为 null
  - `evidenceRefs`：该 attempt 所有 evaluation 的 evidence hash 去重集合
  - `createdAt`
- `formatHandoff(handoff)` 渲染紧凑确定性 Markdown 段（Goal/Attempt status/Done/Remaining/Decisions/Next steps/Pitfalls/Previous verification failure/Evidence refs/Checkpoint）；null → 空串。
- `MissionRuntime.buildHandoffForTask(taskId,{missionId})`：取该任务**最近一次** attempt 生成简报；没有 attempt 返回 null；查询只读，不改状态。
- **MissionDriver 集成**：在 `claimTask` **之前**读取 handoff（避免拿到刚创建的空 attempt），把 `handoff` 作为 `worker.run({missionId,task,attempt,handoff,runtime,effects})` 的输入传给 worker。首次执行 handoff 为 null；验证失败后的重试会收到上一 attempt 的 failure/done/remaining/decisions/checkpoint/evidence refs，无需重放旧对话全文。
- Handoff 是给下一个 worker 的数据/提示；真源仍是 Mission JSONL 事件与 artifact store。

## 四、证据

- `tests/handoff-artifacts.test.js`（4/4）：
  1. ArtifactStore 去重、持久化重载、sha256 校验、篡改检测；
  2. MissionRuntime 在配置 store 时拒绝作弊 checkpoint 与未知 evidence hash，且拒绝时不改状态；真实 artifact 通过后 mission completed；
  3. MissionDriver 重试 worker 收到结构化 handoff（fromAttemptId/epoch/failure/done/remaining/decisions/nextSteps/pitfalls/output/checkpoint/evidenceRefs），任务最终完成；
  4. formatHandoff 确定性渲染与 null 处理。
- `evals/suites/m2-handoff-artifacts.mjs` → `evals/reports/m2-handoff-artifacts.{json,md}`（4/4）。
- 全仓库测试 **64/64**（原 60 + 本 ADR 4）；其它 eval 套件保持通过。

## 五、明确未实现 / 后续

- **workspaceCommit 的真实 git 校验**：当前只保存/展示 workspaceCommit 字符串，不验证 git 对象存在或工作区状态；artifactRefs 与 sessionSeq 仅做上述校验。
- **真实 DSH/ACP/CLI worker/evaluator 适配器**仍未来接入；当前是进程内适配器。
- 自动工具调用 → EffectLedger 拦截、独立评估子账户预算保护、自动后台调度、并行 DAG、合并队列、容器隔离、HITL 未实现。
- 工件库的保留期/容量配额/加密/压缩/GC 未实现；handoff 目前由 worker 提供的字段 + evaluation 派生，不自动生成自然语言建议。
