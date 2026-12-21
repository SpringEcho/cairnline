# ADR-0033：worktree 工人隔离 + MergeQueue 串行集成（M3 第二片）

> [English](0033-worktree-merge-queue.en.md) | 中文

- 状态：Accepted
- 日期：2026-12-20
- 里程碑：M3 进行中（`0.3.0-alpha.0`）

## 背景

M3 退出标准要求 N 工人在独立工作区并行执行、冲突可解。ADR-0032 已提供有界并发 DAG 调度，但工人仍共享工作区；本片增加 git worktree 隔离与串行合并队列。

## 实现（`src/mission/worktree.js`，自 `src/index.js` 导出）

### WorktreeManager

- `new WorktreeManager({repoDir, worktreeDir?})`；`worktreeDir` 默认 `<repo>/.cairnline/worktrees`，可放仓库外。
- `create({taskId, attemptId, baseRef='HEAD', branch?})`：为每次 attempt 创建独立 worktree + 分支 `cairnline/wt-<safe attemptId>`（或显式 branch）；校验 branch/baseRef 防选项注入；返回 `{taskId,attemptId,branch,path,baseRef,baseCommit}`。
- `commitWorktree(path, message)`：`git add -A`；无变化返回 `{changed:false,commit:null}`；有变化提交并返回 `{changed:true,commit,branch}`。提交使用 `-c user.name=Cairnline -c user.email=cairnline@local`，不依赖全局 git 身份。
- `list()`：解析 `git worktree list --porcelain`；`remove(path,{force:true})`：`git worktree remove --force` + `prune`。
- 主工作区不被修改；并行 worker 可在 `worker.run` 内按 `attempt.id` 创建 worktree、写文件、提交，并把 branch/commit 写入 output/handoff/evidence。

### MergeQueue

- `new MergeQueue({repoDir, targetBranch='main', baseRef='HEAD', worktreeDir})`：在 `<worktreeDir>/integration` 建立/复用一个 integration worktree。`targetBranch` 不存在时从 `baseRef` 创建（测试用 `cairnline/integration`）。注意：若 targetBranch 已在主工作区 checkout，git 不允许同一分支挂两个 worktree，建议使用独立 integration 分支/目录。
- `enqueue({id?, ref, taskId?, attemptId?})`：ref 为分支或 commit（拒绝 `-` 开头）；FIFO；`status()` 返回队列/已集成/历史。
- `processNext({resolve?})`：
  - 在 integration worktree 执行 `git merge --no-ff --no-edit <ref>`；
  - 成功：记录 mergeCommit，出队并加入 integrated/history；
  - 冲突：读取 `git diff --name-only --diff-filter=U`；若无 resolver 或其返回 `false`/抛错 → `git merge --abort` 保持 integration 干净，**item 留在队首**，返回 `{status:'conflict', conflicts}`；
  - 有 resolver：`await resolve({item, conflicts, worktreePath, repoDir, git})` 可编辑冲突文件；成功后队列 `git add -A` + `git commit -m "cairnline: resolve conflicts for <id>"` 完成 merge commit，记录 `resolvedConflicts`，出队并继续。
  - 非冲突失败：abort 并返回 `{status:'error', error}`，item 留队首。
- `drain({resolve?, max=100})`：按 FIFO 连续合并，遇到未解决冲突/错误即停止；重试 `drain({resolve})` 会先重试队首冲突项，成功后继续后续项；返回 `{results, integratedCount, pending}`。

## 证据

- `tests/worktree-merge.test.js`（4/4）：
  1. 两个 attempt 独立 worktree/分支，写入提交互不影响，主工作区文件不变；无变化提交 changed=false；list/remove 正常；
  2. MissionDriver.runParallel + WorktreeManager：两个并行 worker 各自在独立 worktree/分支提交不同文件，`maxConcurrent=2`、2 个独立分支/commit、主工作区无任务文件；
  3. MergeQueue 干净集成两个分支到 `cairnline/integration`：2 integrated、pending 0、两个文件均出现、integration 分支 HEAD 存在、主工作区仍在 main；
  4. 冲突场景：第一个合并成功；第二个冲突返回 `conflicts:['line.txt']`、pending 1、abort 后 integration 无 MERGE_HEAD 且保持 `line=one`；带 resolver 重试完成 merge commit，最终文件 `line=resolved`，integrated 2、pending 0，主工作区仍 `line=base`。
- `evals/suites/m3-worktree-merge.mjs` → `evals/reports/m3-worktree-merge.{json,md}`（4/4）。
- 全仓库测试 **114/114**（原 110 + 本 ADR 4）；其它 eval 套件保持通过。

## 明确未实现 / 后续 M3 切片

- 尚未自动把 `runParallel` 的 worker 生命周期/合并入队接到 `MissionDriver`（当前 worker 自己创建 worktree/commit，集成由调用方/队列驱动）；
- 冲突解决任务（restricted-budget conflict task）与人工升级/HITL 尚未自动编排；`resolve` 由调用方提供；MergeQueue 当前为进程内队列，无持久化/重启恢复/多 Host 锁；
- 容器后端（M3 必选、随安装目录自包含、无全局 Docker 验证）尚未实现；本地小模型嵌入/外部 API、非 DSH worker adapter 未实现；
- 过期工人被拒仍由 MissionRuntime epoch/租约与 submit/evaluate fence 保证（ADR-0016/0021），尚未增加 worktree 级 stale-branch 自动清理策略；合并队列跨进程持久化/单写者锁仍待做。
