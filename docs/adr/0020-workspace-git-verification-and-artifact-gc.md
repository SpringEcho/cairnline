# ADR-0020：workspaceCommit Git 校验与 ArtifactStore 保留策略/GC

> [English](0020-workspace-git-verification-and-artifact-gc.en.md) | 中文

- 状态：Accepted
- 日期：2026-12-20
- 里程碑：M2 主体第五片（承接 ADR-0018/0019）

## 背景

ADR-0018 只把 `checkpoint.workspaceCommit` 当作字符串保存，没有验证该 commit 是否真实存在于工作区仓库；ArtifactStore 也没有任何配额或清理能力，长期运行会无限增长。本 ADR 补齐这两项“引用有效/资源可回收”的缺口。

## 一、Workspace Git 校验（`src/mission/workspace.js`）

- `verifyGitCommit(workspaceDir, commit, {timeoutMs=5000, git='git'})`：
  - commit 必须是 1–256 字符字符串、不以 `-` 开头、不含空白/NUL（防 argv 选项注入）；`workspaceDir` 必须存在；
  - 执行 `git -C <workspaceDir> cat-file -e <commit>^{commit}`（`spawnSync`、argv 数组、stdio ignore、5s 超时），status 0 视为存在；支持完整/缩写 commit 与 `HEAD` 等 commit-ish，但必须解析为 commit 对象（`^{commit}`）；
  - 不访问网络；仅证明 commit 对象在本地仓库对象库中可达解析，不证明工作区干净/diff/artifacts 与该 commit 一致。
- `resolveGitHead(workspaceDir)`：`git rev-parse --verify HEAD^{commit}`，返回 40/64 位十六进制 hash 或 null。
- `workspaceVerifier(workspaceDir)` 返回 `commit => verifyGitCommit(...)`。
- **MissionRuntime 接线**：构造可选 `workspaceDir`（自动使用 git 校验）或自定义 `workspaceVerifier(commit)` 函数。`_verifyCheckpoint` 在写 `attempt.submitted` 之前校验：若 `checkpoint.workspaceCommit` 非空，必须为可验证字符串且 verifier 返回 true，否则抛 `CHECKPOINT_CORRUPT`，**不写事件、attempt 保持 active**。未配置 workspaceDir/verifier 时行为与 ADR-0018 一致（兼容现有测试）。
- 证据：真实临时 git 仓库（init/config/commit）验证合法完整/缩写/HEAD commit、未知 hash、`--help`、`-n`、带分号字符串、缺失目录全部按预期；MissionRuntime 拒绝无效 workspaceCommit 后仍可提交有效 commit 并完成评估；自定义 verifier 亦被采用。

## 二、ArtifactStore 保留与 GC（`src/mission/artifacts.js`）

- 构造可配 `maxAgeMs`、`maxBytes`（默认 null）。
- `stats()`：`{count,totalBytes,oldestCreatedAt,newestCreatedAt,maxAgeMs,maxBytes}`（size 来自 blob 文件，时间来自 meta.createdAt）。
- `delete(ref)`：删除 blob 与 meta；返回是否删除了任何文件；非法 ref 返回 false；重复删除幂等返回 false。
- `gc({maxAgeMs?,maxBytes?,now?,dryRun?})`（默认取构造配置；`now` 默认时钟）：
  1. 先按年龄：`createdAt` 存在且 `now - createdAt > maxAgeMs` 的工件标记删除（严格大于，边界保留）；
  2. 再按字节配额：对剩余工件按 createdAt 从旧到新（无 createdAt 视为最旧）逐个标记，直到 `totalBytes <= maxBytes`；
  3. `dryRun:true` 只返回将删除列表，不删除；实际执行删除后返回 `{removed, removedCount, freedBytes, remainingBytes, remainingCount, dryRun, maxAgeMs, maxBytes, now}`。
- **调用方责任**：当前 ArtifactStore 没有引用图/钉住机制，不知道哪些 blob 仍被 live checkpoint/evidence 引用；GC 是显式管理操作，调用方必须自行保证不删除在用工件。尚未自动定时 GC，也尚未在 put 时强制配额。
- 证据：3 个工件（3/11/5 字节，创建于 1000/2000/3000）在 now=3500、maxAgeMs=1500 下：dry-run 仅报旧工件且不删除；实际 gc 删除最旧、释放 3B、保留 16B；maxBytes=5 时按最旧优先再删 2 个、剩 5B；delete 幂等、stats 归零。

## 三、验证与测试

- `tests/workspace-gc.test.js`（3/3）。
- `evals/suites/m2-workspace-gc.mjs` → `evals/reports/m2-workspace-gc.{json,md}`（4/4）。
- 全仓库测试 **71/71**（原 68 + 本 ADR 3）；其它 eval 套件保持通过。

## 四、明确未实现 / 后续

- 引用图与“钉住”（live checkpoint/evidence 引用的工件不被 GC）、GC 自动调度、软配额预警、压缩/加密、多副本/远程工件；
- workspaceCommit 与工作区实际文件状态/diff/artifact 对应关系校验（目前只验证 commit 对象存在）；
- child session 预算自动绑定、自动工具→effect 拦截、评估子账户预算保护、真实 DSH 宿主集成与实 provider 任务、ACP/CLI/容器 adapter、后台自动调度、并行 DAG、合并队列、HITL 仍未实现。
