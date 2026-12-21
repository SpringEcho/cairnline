# M3 进度与验收（0.3.0-beta，已条件收口 — 历史切片记录）

> **模型自述（外部不信任）**：本页的状态、验收与“已完成/PASS”结论是我（模型）的第一人称自述，不是独立外部审计结论。外部读者不应直接信任这些自述；请以 git 提交、CI 运行日志、可复现命令及原始报告为准。

- M2 已于 `0.2.0-alpha.0` 按声明范围收口，见 [m2-acceptance.md](m2-acceptance.md)。
- **当前总状态（2026-12-21）**：M3 已以 `0.3.0-beta` 条件收口；最终验收见 [m3-acceptance.md](m3-acceptance.md)。下方 ADR-0032–0064 是各切片的历史记录；其中“尚未完成/待做”是当时状态，已由后续 ADR-0065–0067（默认隔离接入/离线安装器/clean-room/外部 provider）与 M4 ADR-0068–0076 覆盖更新。第二台物理干净机器与 3 个外部贡献者按用户决定暂缓。

## DESIGN §14 M3 目标 / 退出标准

- 目标：持久工作流、任务板租约与围栏、Handoff、worktree 工人隔离、合并队列、冲突任务、**容器后端（必选，强隔离随安装目录自包含交付）**、本地小模型嵌入 + 外部 API、首批非 DSH worker 适配器。
- 退出标准：并行修复夹具通过（N 工人独立工作区、冲突可解、过期工人被拒）；重启续跑成功；容器后端在无全局 Docker 的干净机器上随包可用，不可用时明确阻塞。

## 已完成切片

### 第一片：并行 DAG MissionDriver（ADR-0032）

- `MissionDriver.runParallel(missionId,{worker,evaluator,concurrency=4,maxSteps=200})`：有界并发 pipeline，复用 runtime 依赖门控（deps→ready）、claim/submit/evaluate 权威流程与 epoch/租约围栏；支持按任务独立 sessionId、可重试错误换 epoch 重试、单 pipeline 错误隔离、maxSteps 上限；返回 maxConcurrent/trace/错误计数。
- 证据：`tests/parallel-driver.test.js` 4/4；`evals/suites/m3-parallel-driver.mjs` 4/4 → `evals/reports/m3-parallel-driver.{json,md}`；全仓库测试 110/110。
- 未实现：worker 独立工作区（worktree 已由 ADR-0033 提供，容器未做）、合并队列已由 ADR-0033 提供但未接自动驱动、跨进程调度锁、本地小模型、非 DSH adapter、容器后端随包交付。

### 第二片：worktree 工人隔离 + MergeQueue 串行集成（ADR-0033）

- `WorktreeManager({repoDir,worktreeDir?})`：`create({taskId,attemptId,baseRef?,branch?})` 为每个 attempt 建独立 git worktree/分支；`commitWorktree` 提交并返回 commit/branch（无变化 changed=false）；`list`/`remove`；不依赖全局 git 身份。
- `MergeQueue({repoDir,targetBranch?,baseRef?,worktreeDir})`：FIFO 队列在 integration worktree `git merge --no-ff --no-edit`；冲突时无 resolver 自动 abort 并保留队首项；resolver 编辑文件后 `git add -A` + merge commit；`drain({resolve})` 串行继续后续项。
- 证据：`tests/worktree-merge.test.js` 4/4；`evals/suites/m3-worktree-merge.mjs` 4/4 → `evals/reports/m3-worktree-merge.{json,md}`；全仓库测试 114/114；并行 driver + 独立 worktree 两 worker 夹具通过，冲突可解夹具通过。
- 未实现：自动将 driver worker 的 worktree/commit 接入 MergeQueue、冲突解决任务/HITL 自动编排、队列持久化/跨进程单写者锁、容器后端、本地小模型/外部 API、非 DSH adapter、过期工件的 stale-branch 清理策略。

## 当时待完成（历史记录；后续已由 ADR-0056–0067 完成收口）

- worktree/容器工作区隔离接入并行 worker 与合并队列/冲突解决任务；
- 持久任务板跨进程租约/围栏、多 Host 调度与单写者锁；
- 容器后端自包含交付与无全局 Docker 干净机器验证（不可用时明确 blocked）；
- 本地小模型嵌入 + 外部 API；ACP/CLI/容器首批 worker adapter；
- 并行修复夹具（N 工人独立工作区、冲突可解、过期工人被拒）+ 重启续跑端到端验收。

### 第三片：MergeQueue 持久化 + 并行 Driver 自动入队（ADR-0034）

- `MergeQueue` 支持 `queueFile`：enqueue/合并/冲突/错误后原子持久化 queue/integrated/history，重启恢复 pending 与队首冲突项。
- `MissionDriver.runParallel` 支持 `mergeQueue`/`resolveMergeConflict`：pass 的 worker 输出 `output.branch`/`output.commit` 在全部 pipeline 收尾后自动入队并 drain；返回 `mergeResults`/`mergePending`；冲突不使 driver reject。
- 证据：`tests/merge-persistence.test.js` 3/3；`evals/suites/m3-merge-persistence.mjs` 3/3 → `evals/reports/m3-merge-persistence.{json,md}`；全仓库测试 117/117。
- 未实现：冲突任务自动编排/HITL、多进程 queueFile 单写者锁/幂等去重、容器后端、本地小模型/外部 API、非 DSH adapter、跨进程任务板锁。

### 第四片：CliWorkerAdapter 非 DSH 外部 CLI worker（ADR-0035）

- `CliWorkerAdapter`：spawn 外部 CLI，stdin + `CAIRNLINE_INPUT` 传 `{missionId,task,attempt,handoff}`；解析 JSON 信封/纯文本/空输出；非零退出 `CLI_EXIT_NONZERO`（transient 默认/permanentOnNonZero 可配）、超时 SIGKILL `CLI_TIMEOUT`、spawn 错误 permanent；可直接作为 `MissionDriver.runParallel`/`runUntilIdle` 的 worker。
- 证据：`tests/cli-adapter.test.js` 4/4；`evals/suites/m3-cli-adapter.mjs` 4/4 → `evals/reports/m3-cli-adapter.{json,md}`；全仓库测试 121/121。
- 未实现：ACP/HTTP/容器 adapter、能力声明/凭据透传/审批、CLI 参数投递与流式进度、容器后端、本地小模型/外部 API、多进程锁。

### 第五片：容器后端能力探测 + 显式 blocked（ADR-0036）

- `probeContainerRuntime({runner,candidates})` 依次 `<cmd> --version`，首个可用返回 runtime/version；全部不可用返回 `blocked:true, code:CONTAINER_RUNTIME_UNAVAILABLE, reason` 与 checked；runner 抛错不逃逸。`ContainerBackend.status()` 缓存结果，`requireOrBlock()` 不可用时抛结构化错误（code/blocked/status:image,required），绝不静默 in-place 降级。
- 证据：`tests/container-backend.test.js` 4/4；`evals/suites/m3-container-backend.mjs` 4/4 → `evals/reports/m3-container-backend.{json,md}`；全仓库测试 125/125。
- **未实现**：自包含容器运行时/镜像模板随安装目录交付、容器内实际执行/隔离参数、容器 adapter、无全局 Docker 干净机器验收、plugin 调度阻塞接入；冲突任务/HITL、多进程锁、本地小模型/外部 API。

### 第六片：过期 worktree/分支清理 + MergeQueue 幂等入队（ADR-0037）

- `WorktreeManager.pruneStale({activeIds,now,maxAgeMs,deleteBranches})`：只处理 worktreeDir 下 worker worktree，保留 activeIds 与 age 内项，永不动主 checkout/integration；移除过期 worktree 并删 `cairnline/wt-*` 分支；路径归一化修复 Windows 斜杠差异。
- `MergeQueue.enqueue` 按 id 幂等去重（pending 或 integrated 已存在直接返回）。
- 证据：`tests/stale-worktree-cleanup.test.js` 3/3；`evals/suites/m3-stale-cleanup.mjs` 3/3 → `evals/reports/m3-stale-cleanup.{json,md}`；全仓库测试 128/128。
- 未实现：多进程 queueFile 锁/并发原子合并、跨进程任务板锁、自包含容器运行时/实际执行/adapter、本地小模型+外部 API、冲突任务/HITL、定期 prune 调度。

### 第七片：MergeQueue 跨进程单写者锁 + 锁内重载（ADR-0038）

- `queueFile` 时使用 `<queueFile>.lock` 原子 mkdir 锁（owner pid；mtime 超 lockStaleMs 清理；等待超时 QUEUE_LOCKED）；`enqueue` 同步锁、`processNext` 异步锁，finally 释放；锁内 `_reload()` 最新 queue/integrated/history 后操作并 `_save()`，避免陈旧实例覆盖。
- 证据：`tests/merge-lock.test.js` 4/4；`evals/suites/m3-merge-lock.mjs` 4/4 → `evals/reports/m3-merge-lock.{json,md}`；全仓库测试 132/132。
- 未实现：通用任务板/账本跨进程锁、租约心跳替代 mtime、自包含容器运行时/实际执行/adapter、本地小模型+外部 API、冲突任务/HITL、定期 prune。

### 第八片：MissionSupervisor tick 集成周期 worktree 清理（ADR-0039）

- `MissionSupervisor({runtime,worktreeManager?,worktreeMaxAgeMs=0,deleteWorktreeBranches=true})`：tick 在 recoverOrphans 后用当前 active attempt ids 调用 `pruneStale`，返回 `prunedWorktrees`（removed/kept/removedIds/keptItems），未配置 manager 时为 null；不触碰主 checkout/integration。
- 证据：`tests/supervisor-prune.test.js` 3/3；`evals/suites/m3-supervisor-prune.mjs` 3/3 → `evals/reports/m3-supervisor-prune.{json,md}`；全仓库测试 135/135。
- 未实现：插件自动定时启动 supervisor timer/多实例锁；自包含容器运行时/实际执行/adapter、本地小模型+外部 API、冲突任务/HITL、通用任务板锁。

### 第九片：本地/外部模型路由基础（ADR-0040）

- `ModelRouter({local?,external?,fallback?,defaultRoute?,probe?})`：status 缓存 configured/enabled/available/model/baseUrl；select auto 优先 local→external，显式 route 主选后按 fallback(local/external/none) 尝试，返回 route/model/baseUrl/fallbackUsed/tried；全不可用抛 MODEL_UNAVAILABLE(blocked=true/tried/status)。
- 证据：`tests/model-router.test.js` 3/3；`evals/suites/m3-model-router.mjs` 3/3 → `evals/reports/m3-model-router.{json,md}`；全仓库测试 138/138。
- 未实现：实际本地小模型嵌入/推理、外部 API 真实请求/超时重试/成本记账、HTTP 健康检查/凭据；自包含容器运行时/执行/adapter、冲突任务/HITL、插件自动 timer/多实例锁、任务板锁。

### 第十片：HTTP 模型客户端（本地/外部 OpenAI 兼容路由，ADR-0041）

- `HttpModelAdapter({baseUrl,model,apiKey?,timeoutMs?,endpoint?,headers?,fetchImpl?})`：POST OpenAI 兼容 chat completions（model/messages/max_tokens/temperature；Bearer apiKey 不落日志），解析 choices[0].message.content/usage/model；非 2xx → MODEL_HTTP_ERROR(status)，非 JSON/缺 content → MODEL_INVALID_RESPONSE，超时/abort → MODEL_TIMEOUT transient；可注入 fetchImpl。
- 证据：`tests/model-client.test.js` 4/4；`evals/suites/m3-model-client.mjs` 4/4 → `evals/reports/m3-model-client.{json,md}`；全仓库测试 142/142。
- 未实现：本地小模型随包嵌入/运行时/进程管理、流式/工具调用/多模态/重试退避/成本记账/HTTP 健康检查/凭据存储；自包含容器后端/实际容器执行/adapter、冲突任务/HITL、插件自动 timer/多实例锁、任务板锁。

### 第十一片：MergeQueue 冲突升级/HITL 记录（ADR-0042）

- 未解决冲突创建/复用 `escalations` 记录（id esc:<itemId>、itemId/ref/taskId/attemptId/conflicts/status open/createdAt），持久化于 queueFile 并随 status().escalations/escalationsList() 暴露；resolver 完成 merge 自动标记 resolved（resolvedBy=resolver/resolvedAt）；`resolveEscalation(itemId,{resolvedBy,note,at})` 人工标记，无匹配返回 null。
- 证据：`tests/merge-escalation.test.js` 3/3；`evals/suites/m3-merge-escalation.mjs` 3/3 → `evals/reports/m3-merge-escalation.{json,md}`；全仓库测试 145/145。
- 未实现：自动创建冲突解决任务/HITL UI/审批通知；自包含容器后端/实际执行/adapter、本地小模型随包嵌入、插件自动 timer/多实例锁、任务板锁、完整并行修复端到端验收。

### 第十二片：冲突解决任务描述符 + escalation 通知回调（ADR-0043）

- MergeQueue `onEscalation` 新建 open escalation 时通知一次（复用不重复；回调异常隔离）；`conflictTaskFor(itemId)` 返回 `{id:conflict-task:<id>,kind:conflict-resolution,goal,conflicts,ref,taskId,attemptId,maxAttempts:2,allowedActions:[read,edit,test],escalationId}`，无 open escalation 或解决后返回 null。
- 证据：`tests/escalation-task.test.js` 2/2；`evals/suites/m3-escalation-task.mjs` 2/2 → `evals/reports/m3-escalation-task.{json,md}`；全仓库测试 147/147。
- 未实现：描述符尚未自动提交 MissionRuntime/调度/HITL UI/审批；通知仅本地回调；自包含容器后端/实际执行/adapter、本地小模型随包嵌入、插件自动 timer/多实例锁、任务板跨进程锁、完整并行修复端到端验收。

### 第十三片：冲突 escalation 物化为 draft Mission（ADR-0044）

- `MergeQueue.dispatchConflictTask({runtime,itemId,missionIdPrefix})`：把 open escalation 的冲突任务描述符物化为独立 draft mission（createMission createdBy=merge-queue + acceptPlan 单任务 pending），幂等（已存在 created:false），无 open escalation 返回 null；不自动 arm/start。
- 证据：`tests/conflict-task-dispatch.test.js` 2/2；`evals/suites/m3-conflict-task-dispatch.mjs` 2/2 → `evals/reports/m3-conflict-task-dispatch.{json,md}`；全仓库测试 149/149。
- 未实现：自动启动/调度该 conflict mission、自动 HITL UI/审批通知、resolver 完成回写 mission 完成；自包含容器后端/实际执行/adapter、本地小模型随包嵌入、插件自动 timer/多实例锁、任务板跨进程锁、完整并行修复端到端验收。

### 第十四片：冲突 mission 显式 opt-in 自动启动（ADR-0045）

- `dispatchConflictTask({...,autoStart=false})`：默认 draft；autoStart:true 在 acceptPlan 后按当前 revision armMission + startMission，返回 started:true、任务 ready；已存在 mission 不重复启动（started:false）。
- 证据：`tests/conflict-task-dispatch.test.js` 3/3；全仓库测试 150/150。
- 未实现：自动驱动该 mission、HITL UI/审批、resolver 完成回写；自包含容器后端、本地小模型随包嵌入、插件自动 timer/多实例锁、任务板锁、完整并行修复端到端验收。

### 第十五片：冲突 escalation ↔ conflict mission 关联持久化与解决回写（ADR-0046）

- MergeQueue `conflictMissions` 随 queueFile 持久化；dispatchConflictTask 记录 missionId/taskId/escalationId/state(draft|running)/dispatchedAt/resolvedAt；conflictMissionFor 返回副本；resolver 完成或人工 resolveEscalation 时将关联 mission 标记 resolved + resolvedAt 并保存。
- 证据：`tests/conflict-task-dispatch.test.js` 4/4；全仓库测试 151/151。
- 未实现：仅记录/标记 state，不实际完成 MissionRuntime conflict mission 任务；无自动驱动/HITL UI/审批；自包含容器后端、本地小模型随包嵌入、插件自动 timer/多实例锁、任务板锁、完整并行修复端到端验收。

### 第十六片：插件 opt-in supervisor 自动定时器 + 生命周期释放（ADR-0047）

- `mission.supervisor={autoStart:false,intervalMs:30000}`；仅 autoStart true 时插件创建 MissionSupervisor 并 start(intervalMs)，注册 ctx.effect 停止钩子；timer unref、无 worker/evaluator 自动配置。
- 证据：`tests/supervisor-autostart.test.js` 2/2；全仓库测试 153/153。
- 未实现：多实例单写者锁；自动带 worker/evaluator 驱动；自包含容器后端/实际执行/adapter、本地小模型随包嵌入、任务板跨进程锁、完整并行修复端到端验收。

### 第十七片：MissionSupervisor 多实例单写者锁（ADR-0048）

- Supervisor start 前原子 mkdir(lockFile)+owner pid；EEXIST 返回 false 不启动 timer；stop 清除 timer 并释放锁，非持有者 stop 不影响他人锁；插件 autoStart 默认 `<dataDir>/mission/supervisor.lock`（可配置），仅 start 成功注册 ctx.effect 释放。
- 证据：`tests/supervisor-lock.test.js` 2/2、`tests/supervisor-autostart.test.js` 2/2；全仓库测试 155/155。
- 未实现：陈旧锁崩溃恢复/租约心跳；通用任务板/账本跨进程锁；自包含容器后端/实际执行/adapter、本地小模型随包嵌入、完整并行修复端到端验收。

### 第十八片：Supervisor 锁陈旧目录回收（ADR-0049）

- `MissionSupervisor` 新增 `lockStaleMs=60000`；start 遇 EEXIST 且锁目录 mtime 超限视为陈旧，删除并重新获取；新鲜锁返回 false 尊重持有者。
- 证据：`tests/supervisor-lock.test.js` 3/3；全仓库测试 156/156。
- 未实现：租约心跳/主动续租；通用任务板/账本锁；自包含容器后端/执行/adapter、本地小模型随包嵌入、完整并行修复端到端验收。

### 第十九片：Supervisor 锁心跳刷新（ADR-0050）

- `tick()` 持有锁时刷新锁目录 mtime（utimesSync）作为心跳，避免长运行持有者被误判陈旧；竞争实例仍被拒绝；stop 释放。
- 证据：`tests/supervisor-lock.test.js` 4/4；全仓库测试 157/157。
- 未实现：锁内 owner pid 存活检查/租约续期协议；通用任务板/账本锁；自包含容器后端/执行/adapter、本地小模型随包嵌入、完整并行修复端到端验收。

### 并行修复端到端验收（ADR-0051）

- 新增 `scripts/m3-parallel-repair-smoke.mjs`：真实临时 git repo + MissionRuntime + runParallel(concurrency=2) + 每 attempt worktree/branch + 自动 MergeQueue + 冲突 resolver + 过期工人拒绝。4 个任务（独立文件 a/b + shared.txt 冲突 c/d）并行执行并集成到 cairnline/integration；旧 worker 在 orphan 后提交被 ATTEMPT_NOT_ACTIVE 拒绝，epoch2 完成。
- 本地结果：**PASS 10/10 checks**（详见 `evals/reports/m3-parallel-repair.{json,md}`）；验证了 M3 退出标准中的“N 工人独立工作区、冲突可解、过期工人被拒”确定性夹具。
- 仍未满足 `0.3.0-beta`：自包含容器后端/无全局 Docker 干净机器验收/实际容器执行与 adapter、本地小模型随包嵌入、真实驱动 conflict mission/HITL UI、通用任务板跨进程锁。

### 第二十片：容器 worker adapter + 严格 blocked（ADR-0052）

- `ContainerWorkerAdapter`：run 前必须 backend.requireOrBlock（无 runtime 抛 CONTAINER_RUNTIME_UNAVAILABLE、不 spawn）；buildArgs 生成 hardened 参数（--network none/--read-only/--memory/--cpus/--pids-limit/--security-opt no-new-privileges/--tmpfs/--volume worktree:/workspace/--workdir）；stdin attempt JSON；解析信封/纯文本；非零退出 CONTAINER_EXIT_NONZERO、超时 SIGKILL CONTAINER_TIMEOUT。
- 证据：`tests/container-worker.test.js` 4/4（fake spawn）；全仓库测试 161/161。
- **本机实测阻塞**：无 docker/podman/nerdctl/buildah，WSL 未安装发行版；真实 backend 调用将抛 CONTAINER_RUNTIME_UNAVAILABLE，无实际容器执行证据。**自包含运行时/镜像随包交付、无全局 Docker 干净机器验收仍未完成（M3 beta 硬阻塞）**；本地小模型随包嵌入、真实 HITL 驱动等仍待做。

### 第二十一片：Dashboard HITL 冲突升级视图 + 人工解决表单/端点（ADR-0053）

- buildDashboardState 支持 mergeQueue 注入 escalations/conflictMissions；renderDashboardHtml 新增 HITL 表格：open escalation 表单 POST /api/escalations/<itemId>/resolve（resolvedBy/note），resolved 显示 resolver/note；createDashboardServer 支持该 POST（JSON/urlencoded，64KB 限制，303 redirect；unknown/unattached 404），其余写方法仍 405。
- 证据：`tests/dashboard-hitl.test.js` 2/2 + `tests/mission-dashboard.test.js` 3/3；全仓库测试 163/163。
- 范围：独立本地 dashboard（非 DSH Web slot），CLI 未自动挂载 queueFile MergeQueue；无认证/CSRF；仅记录人工解决，不驱动 conflict mission 完成/通知；自包含容器运行时/执行/adapter、本地小模型随包嵌入、0.3.0-beta 其余项仍待做。

### P0 安全与一致性止血（ADR-0054）

- CLI worker 默认 env 白名单、inheritEnv 过滤 secret；Dashboard resolve 需随机 token + Origin/Sec-Fetch-Site，resolveEscalation 锁内 reload/save；ContainerWorkerAdapter 镜像 digest（默认）、非 root user、--cap-drop ALL、extraArgs allowlist（--env/--label/--ulimit/--tmpfs）；conflictMission 解决只标 escalationResolved 不改 state（完成权威仍 MissionRuntime）；热重载不再自动 orphan（autoRecoverOnHotReload 默认 false；global boot registry per dataDir）。
- 证据：定向 6 文件 18/18；目标全仓库 166（CI 复核）；ADR-0054。
- 仍未解决：自包含容器运行时/真实执行验收、通用任务板/账本锁、本地小模型随包嵌入、真实 conflict mission 驱动/HITL 通知等。

### P1 一致性续修（ADR-0055）

- `dispatchConflictTask` 纳入 queueFile 锁（持锁 QUEUE_LOCKED 不创建 mission，释放后成功）；`scripts/dashboard.mjs` 新增 --merge-queue-file/--repo-dir/--worktree-dir/--target-branch 并自动挂载 MergeQueue，HITL 表单带随机 token。
- 证据：`tests/conflict-task-dispatch.test.js` 5/5；文档 ADR-0055。
- 仍未解决：自包含容器运行时/真实执行验收（M3 硬阻塞）、通用任务板/账本实例锁、本地小模型随包嵌入、真实 conflict mission 驱动/HITL 通知。

### 真实容器执行：QEMU microVM 容器后端（ADR-0056）

- `src/mission/qemu-container.js`：QEMU 11.2 TCG + Alpine 3.25 minirootfs 临时 microVM（-nic none、无盘、256MB、initramfs 内存 rootfs、每 attempt 独立 guest）；`QemuContainerBackend.run` 注入 /init、/worker.sh、/input.json、/workspace，串口 marker 解析；`QemuContainerWorkerAdapter` 接入 MissionDriver；`scripts/provision-qemu-runtime.mjs` 下载并 SHA-256 校验 QEMU/Alpine 资产并静默安装到运行目录。
- 实测：`scripts/m3-qemu-container-smoke.mjs --runtime-dir D:/dsh/cairnline-runtime` 真实启动 QEMU microVM，Alpine 3.25.0 x86_64，nonLoopbackNics=0，MissionRuntime+MissionDriver 任务 completed、attempt settled、evidence=1 → **PASS 6/6 checks**，报告 `evals/reports/m3-qemu-container.{json,md}`；单测 `tests/qemu-container.test.js` 3/3。
- 范围：QEMU microVM 不是 OCI/Docker 镜像；运行时资产不提交 git，由 provisioning 下载到运行目录（离线安装器/随包资产打包仍需收口）；guest worker 为 root（隔离在无盘无网络 VM 内）；容器内并行修复端到端/本地小模型/HITL/通用锁仍待做；0.3.0-beta 未发布。

### QEMU 离线运行时 bundle（ADR-0057）

- `verifyQemuBundle` + `scripts/build-qemu-offline-bundle.mjs`：从 provisioned runtime 构建独立 bundle 目录（qemu/** + cache/kernel/minirootfs + manifest SHA-256），校验必需资产/路径安全/哈希；构建后立即验证。
- 实测：`build:qemu-bundle` built & verified；`smoke:qemu-offline` 从 D:/dsh/cairnline-runtime/qemu-offline-bundle 真实启动 QEMU microVM → **PASS 6/6 checks**，报告 `evals/reports/m3-qemu-container-offline.{json,md}`；单测 `tests/qemu-container.test.js` 4/4。
- 仍未完成：发布安装器/MSI/离线 zip 发行件、全新无缓存无网络干净机器安装验收、容器内 worktree 并行修复闭环、本地小模型随包嵌入、HITL 真实驱动/通知、通用锁、M3 重启续跑验收与 0.3.0-beta。

### QEMU 运行时离线发布 zip（ADR-0058）

- `scripts/package-qemu-release.mjs`：构建 bundle → tar.exe 打 zip（cairnline-qemu-runtime-0.3.0-alpha.0-win-x64.zip，301,428,438 bytes，SHA-256 614d9103947981ef460cf17f45a5ae27d25d582ec3897c27564baea089db7c7b）→ 解压到全新临时目录 → verifyQemuBundle → 从解压目录真实 QEMU microVM smoke。
- 实测：`verifiedExtracted=true`，解压后 smoke **PASS 6/6**（Alpine 3.25.0 x86_64、nonLoopbackNics=0、mission completed、evidence=1）；报告 `evals/reports/m3-qemu-release.json`、`m3-qemu-release-smoke.{json,md}`。
- 仍未完成：另一台全新无缓存机器的干净 runner 安装验收；容器内 worktree 并行修复闭环、本地小模型随包嵌入、HITL 自动驱动/通知、通用任务板/账本锁、M3 重启续跑验收、0.3.0-beta。

### QEMU worktree 快照输入 + guest 文件回传（ADR-0059）

- `collectWorktreeFiles`/`applyWorktreeFiles` + `QemuContainerWorkerAdapter({syncWorktree})`：worktree 文本快照注入 guest `/workspace`（跳过 .git/node_modules/二进制/超限），guest JSON envelope 返回 files，仅 syncWorktree:true 回写且拒绝路径逃逸；修复 workspace 目录 cpio 注入。
- 实测：`smoke:qemu-worktree` 真实 QEMU guest 读写 worktree 快照并回写共享文件/新文件 → **PASS 4/4**，报告 `evals/reports/m3-qemu-worktree.{json,md}`；单测 `tests/qemu-container.test.js` 6/6。
- 仍未完成：容器版并行修复自动提交/分支回传 + MergeQueue 端到端、本地小模型随包嵌入/真实推理、HITL 自动通知、通用任务板/账本锁、另一台干净机器从发行件验收、M3 重启综合验收、0.3.0-beta。

### 容器版并行修复端到端验收（ADR-0060）

- `QemuWorktreeWorkerAdapter`：每 attempt 独立 worktree → QEMU microVM 快照注入/guest 编辑/文件回传 → host commit branch/commit → MissionDriver.runParallel 自动 MergeQueue。`scripts/m3-qemu-parallel-repair-smoke.mjs`：4 个真实 QEMU microVM worker（a/b 独立文件、c/d shared.txt 冲突），concurrency=2，自动集成 + resolver 解决冲突。
- 实测：**PASS 8/8 checks**（mission completed、maxConcurrent=2、4 独立 branch/commit、4 integrated、conflict resolved、merged files present、primary untouched、QEMU runtime available）；报告 `evals/reports/m3-qemu-parallel-repair.{json,md}`。
- 仍未完成：本地小模型随包嵌入/真实推理、conflict mission 真实 driver 完成回写/HITL 通知、通用任务板/账本锁、另一台无缓存无网络干净机器从 release zip 验收、M3 重启续跑综合验收、0.3.0-beta。

### 本地小模型运行时 + 真实推理（ADR-0061）

- `LlamaCliModelAdapter`（src/mission/local-model.js）：调用随运行目录交付的 llama.cpp b13547 Win CPU 二进制 + TinyStories-260K GGUF，无网络/无 API key；status blocked 显式 `LOCAL_MODEL_UNAVAILABLE`；异步 chat 构造 llama-cli 参数、解析生成内容、超时/失败/空输出结构化错误；可注入 spawnImpl 单测。
- `scripts/provision-local-model.mjs` SHA-256 固定下载并解压 llama.cpp 二进制与模型到运行目录（本机 D:/dsh/cairnline-runtime/local-model，资产不提交 git）；`scripts/m3-local-model-smoke.mjs` 真实推理 `Once upon a time` 24 tokens，输出非空且 greedy 两次一致，**PASS 5/5 checks**，报告 `evals/reports/m3-local-model.{json,md}`；单测 `tests/local-model.test.js` 3/3。
- 说明：TinyStories-260K 是真实本地 GGUF 小模型，用于离线推理 smoke，不是指令跟随助手模型；外部 API 路径已有 ModelRouter/HttpModelAdapter 本地 HTTP 测试，真实外部 provider key 未配置。

### 冲突 mission 真实驱动完成 + HITL 通知（ADR-0062）

- `MergeQueue.driveConflictMission({runtime,itemId,worker,evaluator})`：锁内 reload/自动 arm+start draft mission → 真实 `MissionDriver.runUntilIdle` → 按 MissionRuntime 最终状态回写 conflictMission（state/completed/authority）→ 发 `conflict_mission.completed` 通知；不自动 resolve escalation（保持 resolver/人工权威）。
- `JsonlOutbox`/`HttpNotifier`/`CompositeNotifier` + MergeQueue notifier：escalation.open 与 conflict_mission.completed 可落 JSONL outbox 或 JSON POST webhook（Bearer/超时/失败结构）；通知失败不破坏任务/队列。
- 证据：`tests/conflict-mission-drive.test.js` 2/2；文档 ADR-0062。
- 仍未完成：通用任务板/账本跨进程实例锁与正式租约协议、另一台全新无缓存无网络干净机器从 release zip 安装验收、M3 重启续跑综合验收、M3 验收报告与 0.3.0-beta 发布。

### 通用 dataDir 实例锁 + 租约（ADR-0063）

- `acquireInstanceLock`（src/core/instance-lock.js）：`<dataDir>/.locks/instance.lock` 原子目录锁 + owner token/pid/heartbeat；跨进程冲突 INSTANCE_LOCKED、stale 过期回收、同 pid 热重载安全接管、旧 handle 不误删新锁、assertHeld 检测 INSTANCE_LOCK_LOST。插件 apply 默认启用（mission.instanceLock.enabled，staleMs 120s），ctx.effect 释放，agent/pre-step 刷新 heartbeat。
- 证据：`tests/instance-lock.test.js` 2/2；`tests/startup-recovery.test.js`、`supervisor-autostart.test.js` apply 路径通过（7/7）。

### M3 重启续跑综合验收 + 收口（ADR-0064）

- `scripts/m3-restart-smoke.mjs`：真实持久化 MissionRuntime events + worktree/MergeQueue queueFile + 实例锁；模拟进程 A 崩溃遗留 active attempt → 进程 B replay + recoverOrphans + epoch 重试 + runParallel 合并 → 进程 C 重开验证持久完成。
- 实测：**PASS 10/10 checks**，报告 `evals/reports/m3-restart-resume.{json,md}`。
- 版本升至 `0.3.0-beta`，验收报告 `docs/m3-acceptance.md`。**按用户指示暂缓**另一台全新无缓存无网络干净机器的安装测试（本机 release zip 全新解压目录真实 QEMU smoke 已 PASS 6/6）。

### QEMU 默认隔离接入 + 离线安装（ADR-0065）

- `mission.isolation` 默认 mode=container/runtime=qemu/allowWorktreeFallback=false；`createQemuIsolation` 解析 config→env→`<dataDir>/runtime/qemu-container`，manifest 校验，缺失 QEMU_RUNTIME_UNAVAILABLE、哈希不符 QEMU_BUNDLE_INVALID，不静默降级；`createWorker` 返回 QemuWorktreeWorkerAdapter；`ctx.cairnlineIsolation` 暴露；`mission.localModel` + `createLocalModelRuntime` 默认 `<dataDir>/runtime/local-model`。
- `scripts/install-qemu-runtime.mjs`：zip SHA-256 校验 + 解压 staging + verifyQemuBundle + 原子替换 + installed.json，纯离线无管理员。本机已安装到 `C:/Users/Fancy/.dsh/cairnline/runtime/qemu-container`，local model 到 `.../runtime/local-model`；live 热重载成功。
- 测试：`tests/qemu-isolation-wiring.test.js` 2/2；`tests/local-model.test.js` 4/4。

### 干净环境离线安装验收（ADR-0066）

- `scripts/m3-clean-room-install-smoke.mjs`：全新空临时 home/cache/temp，release zip SHA-256 校验并安装到 fresh `<home>/cairnline/runtime/qemu-container`；sanitized PATH=`C:\\Windows\\System32;C:\\Windows`（无 docker/podman/qemu）、无代理/无 QEMU env hook；验证插件默认 resolver mode=container/blocked=false/bundleOk=true 并真实 QEMU microVM smoke。
- 实测：**PASS 6/6 checks**，报告 `evals/reports/m3-clean-room-install.{json,md}`。
- 边界：同物理机 clean-room；第二台物理干净机器仍为用户暂缓项。

### 外部 API adapter 验收（ADR-0067）

- `scripts/m3-external-api-smoke.mjs`：真实 TCP HTTP OpenAI-compatible loopback server（非 fetch mock），ModelRouter 选 external → HttpModelAdapter Bearer 请求 → content/usage 解析；**PASS 5/5 checks**，报告 `evals/reports/m3-external-api.{json,md}`。
- 边界：环境无 DEEPSEEK/OPENAI/ALIYUN key，真实第三方 provider 未调用，不声称完成。
