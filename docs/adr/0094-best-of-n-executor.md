# ADR-0094：Best-of-N 执行器（隔离候选 worktree / 验证器选优 / 预算上限）

状态：Accepted；日期：2026-12-26；里程碑：M4 `0.4.0-alpha.0`

## 背景

ADR-0093 的路由已经把「可验证且复杂」的任务标为 `best-of-n` 并给出 candidates，但执行层尚未落地：AutoPilotRunner 仍只跑单候选 DAG（`driver.runParallel`）。没有执行器时，best-of-n 只是标签。要真正把推理算力换成可靠性，需要：N 个严格隔离的候选执行、每个候选由独立 evaluator 判定、按验证结果选优、受候选数/并发/成本上限约束、失败候选的 worktree 清理、赢家分支可交给 MergeQueue 集成。

## 决策

新增 `src/mission/best-of-n.js` 的 `BestOfNExecutor`，并在 `MissionDriver.runBestOfN` 与 `AutoPilotRunner.runBestOfN` 两层接入。

### BestOfNExecutor.run(options)

- 输入：`{ missionId?, task, worker, evaluator, candidates=3, concurrency=2, budget:{maxCandidates,maxCostMicros}, worktrees?, baseRef='HEAD', handoff?, stopOnPass=true, onCandidate? }`。
- 候选数：`min(candidates, budget.maxCandidates)` clamp 到 1–9；`concurrency` clamp 到 1..候选数。
- 隔离：每个候选生成唯一 `attemptId = <taskId>-bon-<tag>-<n>`；若传 `WorktreeManager`，用 `create({taskId, attemptId, baseRef, branch: 'cairnline/bon-'+attemptId})` 建独立 worktree+branch，worker 输入带 `cwd/worktreePath/branch`；worker 完成后 `commitWorktree` 提交该候选改动并把 `{branch, commit, worktreePath, candidateAttemptId}` 附到对象 output 上。
- 评估：对每个候选调用独立 `evaluator.evaluate({ missionId, task, attempt: candidateAttempt, candidate:{index,number,total}, worktreePath, branch, baseRef, ... })`；pass 需满足 evaluator 契约（evidence 带非空 hash，由上层 runtime 最终校验）。
- 选择：按 `concurrency` 分批运行；每批结束若有 pass，`stopOnPass=true` 时立即停止后续批次（`stopReason:'passed-early'`），在 pass 中按 evaluator 数字 `score` 降序（同分取较小 index）选出赢家；`stopOnPass=false` 则全部跑完再按分数选。若无 pass，选分数最高的失败候选作为 `selected` 供上层记录失败/重试，并在 `passing:false` 时清理全部候选 worktree。
- 清理：非赢家候选 worktree 通过 `WorktreeManager.remove()` 移除；赢家 worktree+branch 保留给集成。
- 预算：`budget.maxCostMicros` 限制累计观测成本（来自 `verdict.costMicros`/`result.costMicros`/`result.usage.costMicros`/`result.cost.micros`），达到上限后不再启动新批次（`stopReason:'cost-cap'`）；`budget.maxCandidates` 限制候选数。
- 返回：`{ missionId, taskId, candidatesRequested, candidatesStarted, concurrency, selected:{index,candidateId,verdict,score,branch,commit,worktreePath,reason}, passing, bestPass, trials:[{index,candidateNo,candidateId,verdict,reason,evidence,score,output,branch,commit,changed,worktreePath,costMicros,durationMs,workerError,evaluatorError}], spentCostMicros, stopReason, exhausted, stoppedEarly, cleaned, elapsedMs }`。

### MissionDriver.runBestOfN(missionId, options)

- 选择 mission 首个 ready task（可 `taskId` 限定）；若 mission 非 running / 无 ready task 返回 `skipped:true`。
- 构造 handoff（含上一轮 failure evidence；`verificationFeedback` 会随候选输入传给 worker）。
- 调 `BestOfNExecutor.run`；选中的候选（pass 或最佳 fail）作为该任务**唯一权威 attempt**：`claimTask` → `submitAttempt`（output 含 branch/commit/worktreePath）→ `recordEvaluation`（pass 用赢家 evidence，fail 记录失败 evidence 并 `_captureFailure`）。
- 返回 `selected/passing/bestPass/trials/stopReason/exhausted/stoppedEarly/spentCostMicros/cleaned/elapsedMs/evaluationId/attemptId/epoch/verdict/feedbackDeliveries/candidateRuns/candidatesStarted/...`；失败时任务按 runtime 规则回到 ready（有剩余 attempts）或被标 failed。

### AutoPilotRunner.runBestOfN(missionId, { parent, signal, candidates, concurrency, budget, taskId, maxRounds })

- 复用与 `run()` 相同的 DSH subagent worker/evaluator 适配器与 WorktreeManager/MergeQueue 配置；候选 worker 是虚拟 attempt（不绑定 runtime session），因此包装为 `runtime:null` 传给 `DshSubagentWorkerAdapter`，避免 `bindAttemptSession` 对虚拟 attempt 报错；选中的权威 attempt 由 driver 记录。
- 每轮 `driver.runBestOfN` 若 `passing && selected.branch`，把 `{id, ref: commit||branch, taskId, attemptId}` 入 MergeQueue，drain 后主工作区只出现赢家改动；`maxRounds` 默认 `config.bestOfNRounds ?? 1`。
- `AutoPilotRunner.run()` 现有 `runParallel` 行为不变；best-of-N 作为显式方法供 AutoPilot 路由为 `best-of-n` 时调用（`routing.mode/candidates` 已由 ADR-0093 返回）。

## 证据

- `tests/best-of-n.test.js` 5 项（真实本地 git worktree）：
  1. 隔离 worktree、batch 2 早停（`passed-early`，只启动 2/3 候选）、`score` 选择、赢家 worktree/分支/commit 存在、输家 worktree 清理；
  2. `stopOnPass:false` 全量评估并按分数选优；`maxCostMicros:150` 在 2 个候选（各 100）后 `cost-cap` 停止；失败轮清理全部 worktree；
  3. `MissionDriver.runBestOfN`：选中候选落为唯一权威 attempt/evaluation，任务 done、mission completed，attempt.output 带 branch/worktreePath；
  4. 失败轮将最佳失败记录的 `verificationFeedback.reason/evidence.note` 传给下一轮全部候选，第二轮 pass 后 completed；
  5. `AutoPilotRunner.runBestOfN`：假 subagent 在隔离 worktree 写文件，候选 2 通过、候选 1 失败；赢家分支合并到 `cairnline/bon-test`，`cand-2.txt` 进入目标分支、`cand-1.txt` 未进入。
- 全量 `node --test`（本轮）与 `check.mjs` 随后报告于最终答复/CHANGELOG。

## 局限与后续

- 候选成本上限只能依赖 worker/evaluator 返回的 cost 字段（当前 subagent 适配器输出通常无 cost），真实成本预算需从 runtime/ledger 注入；`maxCostMicros` 是批次级启发式。
- 赢家选择按 evaluator `score`（若有）否则批次内顺序；同分/无分数时非全局最优，只是第一个通过的。
- 非赢家 worktree 被移除，但对应 git 分支保留（审计）；大量 best-of-N 需定期清理分支。
- 候选是并行批次而非滑动任务池：一个慢候选会拖住整批；`stopOnPass` 只在整批完成后生效。
- 尚未用真实 provider 做 `single-pass vs verifier retry vs best-of-N` 的同预算 A/B（下一步）；示例中 worker 仅写文件，真实 subagent 候选仍需用真实 p<1 任务验证收益与成本。

## 追加修复（2026-12-26 00:0x，Ubuntu CI 暴露）

- Ubuntu CI 上 `BestOfNExecutor` 用例的"losing candidate worktree removed"断言失败：`git worktree remove --force` 在 Linux Git 版本下可能拒绝/残留目录。`WorktreeManager.remove` 现在在 `--force` 且命令非零退出时用 `fs.rmSync(worktreePath,{recursive:true,force:true})` 兜底并 `git worktree prune`，返回值改为命令成功或目录已不存在。`tests/best-of-n.test.js` + `tests/worktree-merge.test.js` 本地 9/9 通过；此前 Windows CI 通过、Ubuntu 仅此一处失败。

## 修正（2026-12-26 00:1x，Ubuntu CI 真实根因）

- 上一注记把 Ubuntu 失败归因于 `git worktree remove` 残留目录并不准确：真实根因是测试在 `concurrency:2` 并发候选下假设 `trials[0]` 一定是 candidate index 0，而 `trials` 按完成顺序 push（Linux 调度下 index 1 先完成，`trials[0]` 其实是保留的赢家）。已修正测试为按 `t.index === 0` 查找失败候选；`WorktreeManager.remove` 的目录残留兜底作为跨平台加固保留。本地 `tests/best-of-n.test.js` 全过。

## 追加：AutoPilotRunner.runRouted 路由执行入口（2026-12-26）

- `AutoPilotRunner.runRouted(missionId, { parent, signal, routing })` 把 ADR-0093 的 routing 决策接到执行层：`routing.mode === 'best-of-n'` → `runBestOfN({candidates, concurrency, budget, taskId})`；`mission`（或默认）→ 现有 `run()` 并行 DAG；`single-pass` → 返回 `{status:'skipped', reason:'single-pass-not-orchestrated'}` 且不派发 mission（调用方直接回答）；未传 routing 时回退 `config.routing.mode ?? 'mission'`。
- 新增 `tests/autopilot-run-routed.test.js` 3/3：best-of-n 参数透传、mission/single-pass 分流、缺 missionId 拒绝与 config.routing fallback。

## 追加：stopOnPass=false 跨批次全局最高分选择修复（2026-12-26）

- 问题：`BestOfNExecutor` 在 `stopOnPass=false` 且 `concurrency < candidates` 时，每个批次各自选出的 passing 候选会覆盖 `selected`，最终可能选中最后一个批次里的低分候选而非全局最高分。
- 修复：所有批次结束后从全部已完成 `trials` 中筛选 `verdict==='pass'`，按 evaluator 数值 score 降序（同分取较小 index）全局选优；无 passing 时才选最佳失败候选；`stopOnPass=false` 全量完成时 stopReason 为 `all-candidates`（`stopOnPass=true` 仍为 `passed`/`passed-early`，cost cap 仍为 `cost-cap`）。
- 测试：新增回归用例 candidates=3, concurrency=1, stopOnPass=false, scores=[0.95(pass), 0.2(fail), 0.7(pass)] → selected.index=0/score=0.95，低分 pass 候选 worktree 被清理；best-of-n 测试 6/6。

## 追加：选中候选 checkpoint/handoff 保留修复（2026-12-26）

- 问题：`BestOfNExecutor` 只保留 worker 返回的 `output`，`checkpoint`/`handoff` 未写入 trial；`MissionDriver.runBestOfN` 提交权威 attempt 时只能从 `chosenTrial.output?.checkpoint` 取值，导致真实 worker 的 checkpoint/handoff 丢失，影响恢复/handoff 语义。
- 修复：trial 新增 `checkpoint: result?.checkpoint ?? null` 与 `handoff: result?.handoff ?? null`；`MissionDriver.runBestOfN` 的 submitAttempt 使用 `chosenTrial.checkpoint ?? chosenTrial.output?.checkpoint ?? null` 与 `chosenTrial.handoff ?? chosenTrial.output?.handoff ?? null`。
- 测试：MissionDriver.runBestOfN 用例的 worker 返回 per-candidate checkpoint/handoff，断言权威 attempt 保留选中候选的 `{sessionSeq:2}` 与 `{summary:'cand-1'}`；best-of-n 测试 6/6。

## 追加：失败候选分支清理（2026-12-26）

- 问题：此前 `BestOfNExecutor` 只移除失败候选 worktree，对应 `cairnline/bon-*` 分支保留，长期运行会累积大量分支。
- 修复：`WorktreeManager.deleteBranch(branch, {force})` 仅允许删除 `cairnline/bon-*` 命名空间下的候选分支（拒绝 `..` 等非法名字）；`BestOfNExecutor` 清理非选中 worktree 后同步删除其分支，`cleaned[]` 记录 `branch/branchDeleted`。选中且 pass 的赢家分支/worktree 保留；失败轮所有候选（含 selected failure）均清理并删除分支。
- 测试：best-of-n 测试断言失败候选分支已删除、赢家分支仍存在；best-of-n + worktree-merge 10/10 通过。

## 追加：真实 provider 的 MissionDriver.runBestOfN 验收（2026-12-26）

- 新增 stage5 `mission-best-of-n` 臂：对 `repo-interval`（真实 DSH headless + DeepSeek chat worker，确定性隐藏测试 evaluator，真实 WorktreeManager 隔离候选）走 `MissionDriver.runBestOfN`（不是直接调 BestOfNExecutor）。
- 真实运行 1 repeat（canonical `evals/reports/m4-stage5-mission-bestofn-acceptance.json/.md`）：**pass=true**；model calls=2、candidateRuns=2、19,599 µCNY、16,817ms；selected index=0 score=1 verdict=pass（branch cairnline/bon-solve-bon-*/commit 存在）；`missionStatus=completed`、attempts=1、evaluations=1、evaluationVerdict=pass；权威 attempt 的 checkpoint 保留为 `{sessionSeq:1, candidate:0}`（验证 checkpoint 保留修复）。
- 说明：本验收证明 `MissionDriver.runBestOfN` 与真实 DSH worker/隐藏测试 verifier/隔离 worktree/runtime 权威记录端到端可用；样本 1 repeat，不是统计性 A/B（A/B 见 ADR-0097/0098）。

## 追加：WorktreeManager.remove 路径安全边界（2026-12-26）

- 风险：此前 `remove(worktreePath, {force:true})` 的强制 fs.rmSync 兜底可被传入任意路径（主仓库/父目录/worktreeDir 外）时误删。
- 修复：`remove` 先将 target 解析为绝对路径并校验必须严格位于本 manager 的 `worktreeDir` 之内（不允许等于 worktreeDir/repoDir 或外部路径），否则直接返回 false；合法 worktree 仍走 git worktree remove + 兜底清理。
- 测试：新增用例验证 remove(repo)、remove(worktreeDir root)、remove(外部目录)、remove(../outside) 均返回 false 且文件保留；合法 worktree 仍可删除；best-of-n + worktree-merge 11/11 通过。

## 状态更新（2026-12-26）

- 早期局限"真实 provider 同预算 A/B 尚未跑"已被后续证据取代：六个合成规范任务均饱和 p=1（ADR-0095 及校准）；两个真实仓库级 p<1 任务 repo-bestofn / repo-guard 完成同预算三臂 A/B（ADR-0097/0098：single-pass 0/2、verifier-retry 2/2、best-of-N 0/2）；MissionDriver.runBestOfN 真实 provider 验收通过（repo-interval，1 repeat，mission completed、attempts=1、evaluations=1、checkpoint 保留）。

## 追加：MissionDriver.runBestOfN 预算接线测试（2026-12-26）

- 新增集成测试：`candidates:3`、`budget:{maxCandidates:1}`、`concurrency:2` → MissionDriver.runBestOfN 只启动 1 个候选（calls=[0]）、selected.index=0、passing=true、status=completed、runtime evaluations=1；验证预算上限从 driver options → BestOfNExecutor 的端到端透传。best-of-n 测试 7/7。

## 追加：单候选 worktree 创建失败的隔离处理（2026-12-26）

- 问题：`BestOfNExecutor` 中某个候选的 `worktrees.create` 抛错会让整批 `Promise.all` reject、整个 best-of-N 轮失败，并可能遗留其他候选的 worktree。
- 修复：runCandidate 内捕获 worktree 创建异常，记录 `workerError = "worktree create failed: ..."`，不调用该候选的 worker/evaluator，仍生成一个 failed trial（其余候选继续）；既有 pass 候选可正常选中并清理输家。
- 测试：注入 worktrees.create 第 2 次调用抛错（candidates=2, concurrency=2）→ workers 只看到 candidate0、passed=true、selected index0、index1 trial workerError 包含 worktree create failed；best-of-n 测试 8/8。

## 追加：deleteBranch 命名空间限制测试（2026-12-26）

- 新增测试：`deleteBranch('main')`、`deleteBranch('cairnline/wt-other')`、`deleteBranch('cairnline/bon-../x')`、`deleteBranch('cairnline/bon-')` 均 false 且原分支保留；`cairnline/bon-candidate` 可删除且删除后 branch list 为空；worktree-merge 测试 6/6。

## 追加：workerRuns/evaluations/feedbackDeliveries 精确计数（2026-12-26）

- 问题：MissionDriver.runBestOfN 之前硬编码 `workerRuns:1`、`evaluations: trials.length`、`feedbackDeliveries: handoff?.failure ? trials.length : 0`，当候选 worktree 创建失败（worker 未调用/evaluator 未调用）或 worker/evaluator 抛错时计数虚高。
- 修复：trial 新增 `workerCalled` / `evaluated` 布尔；driver 返回 `workerRuns = trials.filter(workerCalled).length`、`evaluations = trials.filter(evaluated).length`、`feedbackDeliveries = handoff?.failure ? trials.filter(workerCalled).length : 0`；retries 语义保持不变。
- 测试：新增 driver 级用例（candidates:2 concurrency:2 第 2 个 worktree.create 抛错 → workerCalls=1、evalCalls=1、res.workerRuns=1、evaluations=1、feedbackDeliveries=0；通过 trial workerCalled/evaluated=true，失败 trial 均 false）；best-of-n 测试 9/9。
