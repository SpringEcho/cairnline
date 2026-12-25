# ADR-0088：accepted 提案 → PR 级变更集（隔离暂存仓库 + 分支/提交 + 补丁 + PR 正文，永不自动 push/apply）

- 状态：Accepted
- 日期：2026-12-25
- 里程碑：M4 `0.4.0-alpha.0`
- 关联：ADR-0069（failure → proposal 管线）、ADR-0085（accepted 提案 materialize 为草稿文件）、ADR-0084（fencing / instance lock）

## 背景

ADR-0085 之后，accepted 提案已能由 `materializeAccepted()` 落成 `evals/`、`skills/`、`policy/`、`context/` 下的草稿文件（`applied` 恒为 `false`、幂等、冲突保留原文件），但「PROPOSAL → PR」仍是空白：草稿文件只是散落在 `outDir` 里的文本，没有可审阅的分支、没有可 `git am`/`git apply` 的统一补丁、没有 PR 正文，人工开 PR 需要手工拼装。

本切片的约束：

- 仓库禁止对 Cairnline 主仓库执行 `git commit` / `git push`；实现也**绝不**执行 `git push`、不联网、不改主仓库的工作树/refs/配置。
- 生成物只是人工审核材料：`applied` 永远为 `false`，不得写入 live `evals/`、`skills/`、`policy/`、`context/` 或任何生效路径。
- 人工触发、可重复运行（幂等）、冲突不静默覆盖、git 不可用/失败时有结构化错误且不留下脏状态。
- 本切片不修改 `src/index.js`、`package.json`、`README*`、`docs/m4-gates*`（由主线接线，见 §5）。

## 选项

- **选项 A：自动 `git push` / 自动开远端 PR。** 需要远端凭据与网络，且把「人工审核」的 gate 挪到了模型/工具调用链上；违背约束。**未采用。**
- **选项 B：在 Cairnline 主仓库里直接建分支并提交。** 会改动主仓库工作树与 refs，违背「不 commit/push 主仓库」约束。**未采用。**
- **选项 C：只生成 diff 文本，不建 git 仓库。** 没有真实 commit id / 分支可供校验，幂等与冲突判定只能靠比对文本，PR 级工作流（branch、format-patch、`git am`）无从谈起。**未采用。**
- **选项 D（采用）：在显式 `outDir` 下建立隔离的暂存 git 仓库**，一个 accepted 提案 = 一个分支 `<branchPrefix>/<id>` + 一个基于暂存仓库 `main`（只有一个空初始提交）的提交；同时产出 `patches/<id>.patch`（`git format-patch`）与 `pr/<id>/pr-body.md`，并用 `outDir/state.json` 记录「本暂存根创建过哪些变更集」。`outDir` 若位于任何已有 git 工作树内则直接拒绝。

## 决定

### 1. 布局（全部在 `outDir` 下，`outDir` 被 `path.resolve`）

| 路径 | 内容 |
| --- | --- |
| `<outDir>/repo/` | 隔离暂存 git 仓库。`main` 分支只有一个空初始提交（提交信息 `chore: initialize Cairnline proposal staging repository`），之后永不移动；提案提交在 `main` 之上；每次完成一个提案后 HEAD 回到 `main`，工作树干净 |
| `<outDir>/artifacts/<dir>/<id>.<ext>` | 复用 ADR-0085 的 materialize 结果（`evals/<id>.json`、`skills/<id>.md`、`policy/<id>.md`、`context/<id>.md`），由 `materializeAccepted()` 写入 |
| `<outDir>/patches/<id>.patch` | `git format-patch -1 --stdout --no-signature <commit>`；含提交信息与 `Proposal-Id / Kind / Reviewer / Decision / Target-Version / Applied: false` 头；可 `git am`（保留提交信息）或 `git apply` |
| `<outDir>/pr/<id>/pr-body.md` | PR 正文：提案 id、kind、category、title、reviewer、decision（accepted）、targetVersion、reviewedAt、evidence、reviewNote、draft、文件清单（路径 + sha256）、分支/基础提交/提交 hash、补丁路径，以及「人工审核产物，未自动生效（applied=false）」与手工应用步骤 |
| `<outDir>/state.json` | 变更集台账（schema `cairnline.proposal-changesets-state/v1`）：`entries[id] = { id, kind, branch, baseBranch, base, commit, files:[rel], fileHashes:{rel:sha256}, artifact, patch, prBody, createdAt }`；tmp + rename 原子写；只在创建成功后更新 |

暂存仓库固定在 `outDir/repo`，不在主仓库内；`outDir` 必填，且 `createProposalChangeset` 会从 `outDir` 向上查找 `.git`，命中任何已有 git 工作树就抛 `CHANGESET_OUTDIR_IN_GIT_REPO` 且不写任何文件——这既保护 Cairnline 主仓库，也避免把暂存仓库嵌进别的仓库。

### 2. 模块 `src/learning/proposal-changeset.js`

```js
import { createProposalChangeset, defaultGitRunner, renderProposalPrBody } from './learning/proposal-changeset.js'

const result = createProposalChangeset(proposals, {
  outDir,                                    // 必填：隔离暂存根目录（绝对化；不得位于任何 git 工作树内）
  branchPrefix = 'cairnline/proposal',       // 分支 = `${branchPrefix}/${id}`
  now = Date.now,                            // 毫秒数或返回毫秒的函数：artifact.generatedAt 与提交日期
  author = { name: 'Cairnline', email: 'cairnline@local' },
  runGit = defaultGitRunner,                 // 可注入的同步 runner：runGit(args, { cwd, env, git }) -> { ok, status, stdout, stderr, error }
  ids = null,                                // 可选：只处理这些 id 的 accepted 提案
  git = 'git',                               // 默认 runner 使用的 git 可执行文件
})
```

`proposals` 可为 `ProposalPipeline` 实例或提案记录数组。**不修改调用方记录**：不调用 `markMaterialized`、不写 `proposals.json`、不改 `applied`；materialize 用 `{...p, applied:false}` 克隆（去掉 `materialized`），因此即便输入记录误带 `applied:true`，产物头部与 JSON 里也恒为 `applied:false`。

**选择与跳过**：只处理 `status==='accepted'`；给了 `ids` 时只处理其中被列出的 accepted 提案，其余 accepted 计入 `skipped.filtered`；`pending_review`、`rejected` 与其他状态计入 `skipped.{pending,rejected,other}`，不写任何东西。没有任何可处理项时直接返回空结果：不建 `outDir`、不调用 git（连续两次纯 skip 的运行 `runGit` 调用次数为 0）。`unsupported-kind`（未知 kind）与 `unsafe-id`（id 不匹配 `/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/`、含 `..`、以 `.` 或 `.lock` 结尾）只报告不落盘；若全部条目都因此被跳过，不建 `outDir`。

**每个提案的创建流程**

1. 未记录条目 → 拒绝复用任何已存在的同名内容：`refs/heads/<branch>` 已存在、`patches/<id>.patch` 或 `pr/<id>/pr-body.md` 已存在、HEAD 不在 `main`、暂存仓库有未提交改动（含未跟踪文件）→ `conflict`，原样保留，什么都不写。
2. `materializeAccepted([clone], { outDir: artifactsDir, now: runAt })`；若 `artifacts/<rel>` 已有不同内容 → `conflict`（带 `existingSha256`/`expectedSha256`，原文件保留）。暂存工作树里若已存在不同内容的同名文件 → `conflict`（并删除本次刚写的 artifact）。
3. `git checkout -q -b <branch> main` → 写 `<repo>/<rel>` → `git add -- <rel>` → `git commit -q -m <message> -- <rel>` → `git rev-parse HEAD` → `git checkout -q main`。提交信息：`proposal(<id>): stage accepted <kind> draft` + `Proposal-Id / Kind / Reviewer / Decision: accepted / Target-Version / Applied: false`。`main` 不动。
4. `git format-patch -1 --stdout --no-signature <commit>` → 独占写 `patches/<id>.patch`（`flag:'wx'`）。
5. 渲染并独占写 `pr/<id>/pr-body.md`。
6. 写台账 `state.entries[id]` 并原子落盘；条目 `status:'created'`，返回 `commit`、`files:[rel]`、`base`、`createdAt`。

**git 调用约定（隔离且可审计）**

- 每条命令都带 `-c commit.gpgsign=false -c core.hooksPath=<repo>/.git/cairnline-no-hooks（不存在的目录，故不执行任何 hook） -c core.autocrlf=false -c core.safecrlf=false -c user.name=<author.name> -c user.email=<author.email> -c init.defaultBranch=main -c advice.detachedHead=false`，并由环境变量 `GIT_CONFIG_NOSYSTEM=1`、`GIT_CONFIG_GLOBAL=NUL`（非 Windows 为 `/dev/null`）、`GIT_TERMINAL_PROMPT=0`、`GIT_AUTHOR_*`/`GIT_COMMITTER_*`（身份与日期取自 options，日期 = `now`，UTC）隔离用户/系统 git 配置（全局签名、hooks、autocrlf、全局 excludes 等都不会干扰）。
- 只用本地命令：`--version`、`init -q -b main`、`commit --allow-empty`、`rev-parse`、`symbolic-ref`、`show-ref --verify --quiet`、`status --porcelain`、`checkout`、`add`、`show <commit>:<path>`、`format-patch`、`branch -D`（仅回滚）。模块中不存在 `push`、`fetch`、`pull`、`clone`、`remote` 的调用；`runGit` 收到的是完整 argv（含 `-c` 前缀）。
- `defaultGitRunner(args, { cwd, env, git })` 用 `spawnSync(git, args, ...)`（无 shell），返回 `{ ok, status, stdout, stderr, error }`；spawn 异常被归一化为 `ok:false`。

**幂等（`already-created`）**：台账已有条目时逐项校验——

1. `refs/heads/<entry.branch>` 存在且 tip === `entry.commit`（被移动/重写 → `conflict`）；
2. `git show <entry.commit>:<rel>` 的 sha256 === `entry.fileHashes[rel]`；
3. 用 `renderMaterializedArtifact({...p, applied:false}, entry.createdAt)` 重算期望内容并与提交 blob **逐字节**比较——提案记录在暂存后被修改（title/evidence/draft/reviewer…）→ `conflict`（不自动更新已提交内容）；kind/路径变化同样 `conflict`；
4. `artifacts/<rel>` 若存在须 sha256 一致（被改 → `conflict`，不改动）；若缺失则从提交 blob 恢复（不覆盖任何已有不同内容）；
5. 若当前 HEAD 正指向该分支：`git status --porcelain -- <rel>` 非空 → `conflict`（保留人的未提交修改）；
6. `patches/<id>.patch` 存在且非空则不动；缺失或为空则从已记录的 commit 重新 `format-patch`；`pr/<id>/pr-body.md` 存在则不动，缺失则按台账/提案重新渲染。

全部通过 → `status:'already-created'`：不产生新提交、不重写 patch/pr-body/artifact、不写台账。**与 `now` 无关**：`now` 只在真正创建时影响 `generatedAt` 与提交日期。

**冲突保留**：`conflict` 条目不带 `commit`、`files: []`，附 `reason`（artifact 冲突还带 `existingSha256`/`expectedSha256`），不写台账条目，原有文件/分支/提交全部原样保留；同一次运行中其他提案照常处理。冲突与错误都不会在任何文件里留下「已创建」记录，因此下次运行仍会重新判定并继续报 `conflict`，直到人工处理。

**失败回滚与结构化错误**

- git 不可用（spawn ENOENT/抛错/非 0、`--version` 失败）：在写任何东西之前探测，直接返回（不抛）`error:{ code:'CHANGESET_GIT_UNAVAILABLE', message }`，`items` 中每个待处理提案 `status:'error'`、`error.code` 同值，`counts.error` 计数；`outDir` 不创建、只发出过 `--version` 这一次 git 调用。
- 创建过程中任一步失败（`checkout`/`add`/`commit`/`rev-parse`/`format-patch` 失败或抛错、写 patch/pr-body/state 失败）：尽力 `git checkout -f main` + `git branch -D <branch>` 删除刚产生的提交，删除本次新建的 artifact/patch/pr-body，不写台账条目；条目 `status:'error'`、`error:{ code:'CHANGESET_GIT_FAILED'（或对应 CHANGESET_* 码）, message }`，`counts.error` 计数，`result.error` 为 `null`（顶层 `error` 只表示「整个暂存根不可用」）。若 `repo/` 是本次新建且本次没有任何成功条目（`created` 与 `already-created` 均为 0），连 `repo/` 一并移除并清理空目录——`outDir` 恢复原状。已有成功条目/既有暂存仓库时只回滚失败条目，其他变更集不受影响。
- 参数/状态类错误**抛**带 `code` 的 `Error`：`CHANGESET_INVALID_OUTDIR`、`CHANGESET_INVALID_NOW`、`CHANGESET_INVALID_PROPOSALS`、`CHANGESET_INVALID_RUNGIT`、`CHANGESET_INVALID_BRANCH_PREFIX`（非合法 ref 前缀，如含空格、`..`、`//`、以 `/`/`.`/`.lock` 结尾、段以 `-`/`.` 开头）、`CHANGESET_OUTDIR_IN_GIT_REPO`、`CHANGESET_STATE_CORRUPT`（台账不可解析）。`outDir/repo` 存在但非 git 仓库 → 结构化 `error.code='CHANGESET_REPO_INVALID'`；已有暂存仓库没有 `main` 分支 → `error.code='CHANGESET_BASE_BRANCH_MISSING'`，条目 `status:'error'`。

**返回值**

```jsonc
{
  "schema": "cairnline.proposal-changeset/v1",
  "outDir": "…", "repoDir": "…/repo", "artifactsDir": "…/artifacts", "patchesDir": "…/patches",
  "branchPrefix": "cairnline/proposal", "baseBranch": "main", "baseCommit": "<main tip sha>|null",
  "generatedAt": 1700000000000,
  "items": [{
    "id": "prop_…", "kind": "skill-draft",
    "branch": "cairnline/proposal/prop_…",   // 冲突/错误/跳过项仍给出将使用的分支名
    "commit": "<40 hex>|null", "files": ["skills/prop_….md"],
    "patchPath": "<abs>…/patches/prop_….patch", "prBodyPath": "<abs>…/pr/prop_…/pr-body.md",
    "artifactPath": "<abs>…/artifacts/skills/prop_….md",
    "status": "created | already-created | conflict | error | unsupported-kind | unsafe-id",
    "base": "<sha>", "createdAt": 1700000000000,          // created / already-created 才有
    "reason": "…", "error": { "code": "…", "message": "…" } // conflict / error 才有
  }],
  "counts": { "created": 0, "alreadyCreated": 0, "conflict": 0, "error": 0, "unsupportedKind": 0, "unsafeId": 0,
              "skippedPending": 0, "skippedRejected": 0, "skippedOther": 0, "skippedFiltered": 0 },
  "skipped": { "pending": 0, "rejected": 0, "other": 0, "filtered": 0 },
  "applied": false, "pushed": false,
  "error": null // 或 { code, message }
}
```

`patchPath` / `prBodyPath` / `artifactPath` 是绝对路径；`files` 是相对仓库根的产物路径（可直接用于 `git show <branch>:<path>`）。`applied` 恒为 `false`，`pushed` 恒为 `false`。

### 3. CLI `scripts/proposals-pr.mjs`

```
node scripts/proposals-pr.mjs --data-dir <dir> [--out <dir>] [--json]
node scripts/proposals-pr.mjs --file <proposals.json> --out <dir> [--json]
node scripts/proposals-pr.mjs --help
```

- `--data-dir <dir>`：读 `<dir>/learning/proposals.json`；`--out` 缺省为 `<dir>/proposal-changesets`。
- `--file <path>`：显式提案文件（与 `--data-dir` 同时给时 `--out` 可省略）；只给 `--file` 时 `--out` 必填。
- `--out <dir>`：隔离暂存根目录（不得位于任何 git 工作树内）。
- `--ids a,b`（可重复）：只暂存这些 accepted 提案；`--branch-prefix <p>`：自定义分支前缀；`--json`：可选（输出本来就是 JSON）。
- 输出：**stdout 只打印结果 JSON**（即 `createProposalChangeset` 的返回值，`--file` 不可读/损坏或参数/状态非法时为 `{ ok:false, applied:false, pushed:false, error:{ code, message } }`）；用法错误把说明打到 stderr。
- 退出码：`0` = 正常（含「没有 accepted 提案」「只有 pending/rejected」「只有 already-created」；提案文件不存在时输出带 `note` 的空结果且不创建任何目录）；`1` = 用法错误、提案库损坏、参数/状态非法，或结果里有任何 `conflict`/`error`/`unsupported-kind`/`unsafe-id`，或顶层 `error` 非空。
- 不自动运行，不修改 `proposals.json`；`package.json` 的 script（如 `"proposals:pr": "node scripts/proposals-pr.mjs"`）由主线添加。

### 4. 为什么这样设计（要点）

- **不自动 push**：PR 是人工审核 gate 的载体；工具调用/模型/定时任务都不应持有远端写权限。工具只把「可审阅材料」准备到本地隔离目录，推送到 fork、开 PR、合并都由人完成；`applied` 永远 `false`。
- **暂存仓库隔离**：`outDir/repo` 是独立仓库，与 Cairnline 主仓库无任何引用/工作树关系；`outDir` 在已有 git 工作树内时直接拒绝；git 调用强制忽略用户/系统配置与 hooks（不签名、不跑钩子、不做 CRLF 改写），提交身份固定为 `Cairnline <cairnline@local>`；唯一的破坏性 git 命令 `branch -D` 只用于回滚本次刚建的临时分支。
- **一个提案一个分支/一个提交**：审阅粒度与提案一一对应，`git log main..<branch>` / `git show <branch>` 即可看清全貌；`main` 只含空初始提交，`format-patch` 产出的是「新增文件」补丁，便于 `git am` 到真实仓库的 fork。
- **台账 + 校验，而不是「分支存在即成功」**：`state.json` 记录创建时的 commit 与文件哈希；重跑时既验台账也验 git 对象与磁盘镜像，既做到「不重复提交」，也能发现人工修改、分支被移动/删除、提案记录漂移，并一律报 `conflict` 而不是悄悄覆盖或悄悄重建。

### 5. 如何人工把 patch 开成 PR

1. 先看 `<outDir>/pr/<id>/pr-body.md` 与 `<outDir>/patches/<id>.patch`，确认 reviewer、decision、targetVersion、evidence 与文件清单；需要浏览分支内容：`git -C <outDir>/repo show <branch>:<path>` 或 `git -C <outDir>/repo diff main..<branch>`（暂存仓库平时停在 `main`，工作树为空是正常的；不要把它当工作分支直接开发）。
2. 在自己的 fork/clone 里（不是 Cairnline 主仓库）：
   ```powershell
   git checkout main; git pull
   git checkout -b cairnline/proposal/<id> main
   git am < <outDir>/patches/<id>.patch      # 保留提交信息与作者；或 git apply --index < <outDir>/patches/<id>.patch
   git log -1; git show --stat HEAD
   ```
   若本机未设 git 身份，`git am` 前先设置 `user.name`/`user.email`（补丁作者是 `Cairnline <cairnline@local>`，提交者是你）。若目标仓库已有同路径文件，`git am` 会报冲突——按普通合并冲突人工处理，工具不会替你覆盖。
3. 人工推送到自己的远端并开 PR：
   ```powershell
   git push -u origin cairnline/proposal/<id>
   # 网页开 PR（base=main，把 pr-body.md 内容贴为正文），或：
   gh pr create --base main --head cairnline/proposal/<id> --title "proposal(<id>): …" --body-file "<outDir>/pr/<id>/pr-body.md"
   ```
4. 人工 review、合并；合并前该提案仍只是 `applied=false` 的审核材料。若需要把某个变更集重新暂存（例如提案记录被改过或要重新生成）：人工删除 `state.json` 中对应 entry、`git -C <outDir>/repo branch -D <branch>`、以及对应的 `patches/<id>.patch`、`pr/<id>/pr-body.md`、`artifacts/<rel>` 后重跑；工具不会自动做这些。

### 6. 测试 `tests/proposal-changeset.test.js`

7 个用例（`node --test tests/proposal-changeset.test.js`，temp 目录 + 真实 `git`，仅本地）：

1. 四种 kind 的 accepted 提案：每个一个分支（`cairnline/proposal/<id>`）一个提交、`main` 不动、HEAD 回到 `main`、工作树干净；提交 blob 与 `artifacts/` 文件一致；patch 非空且含 `diff --git a/<rel> b/<rel>`、`new file mode`、`Proposal-Id`、`Applied: false`；pr-body 含 id/kind/reviewer/decision/targetVersion/evidence/文件清单/「人工审核产物，未自动生效（applied=false）」；pending/rejected 不处理；`proposals.json` 未被重写、`applied` 仍为 `false`；把每个 patch `git am` 到独立「消费方」仓库后文件内容与产物一致。
2. 重复运行（含更晚的 `now`）：`already-created`、无新提交（`git rev-list --all --count` 不变）、patch/pr-body/artifact 的 mtime 与内容不变、台账不变；删除 patch 与某个 artifact 镜像后重跑仅从已记录 commit 自愈恢复，不产生新提交。
3. pending/rejected 跳过；`ids` 过滤只处理被选中的 accepted（其余计入 `skippedFiltered`）；只含 pending/rejected/未知 id 时不建 `outDir`、不调用 git；输入记录带 `applied:true` 时产物与结果仍为 `applied:false` 且原数组对象不被修改；`unsupported-kind`/`unsafe-id`（含 `../../escape`、`prop_dot.`）不落盘。
4. 冲突：同名外来分支 → conflict 且分支 tip/内容不动、不写台账、其余提案照常；`artifacts/` 已有不同内容 → conflict + existing/expected sha256、原文件保留、不建分支、不写台账、无 patch；无台账却有陈旧 patch → conflict 保留；暂存分支工作树有未提交修改 → conflict 保留修改；`artifacts/` 事后被改 → conflict，改回后 `already-created`；已记录分支被删 → conflict 且不重建；提案记录事后被改 → conflict；暂存仓库 `main` 有未跟踪文件 → 新提案 conflict 而不夹带提交，清理后 `created`。
5. git 不可用（所有调用返回失败/抛错）→ 顶层 `error.code='CHANGESET_GIT_UNAVAILABLE'`、全部条目 `status:'error'`、`outDir` 不存在、只探测过一次；`commit` 失败 → 条目 `status:'error'`（`CHANGESET_GIT_FAILED`）、回滚后 `outDir` 不存在，换时钟重跑成功；`format-patch` 失败（提交已存在）→ 分支/提交被回滚、无孤儿提交、重跑成功且无重复；既有暂存根上失败 → 老条目 `already-created` 不受影响、失败条目产物被清理、重跑补齐；缺 `outDir`/非法 `branchPrefix` 抛错；`outDir` 位于已有 git 仓库内抛 `CHANGESET_OUTDIR_IN_GIT_REPO` 且外层仓库 `git status` 干净、提交数不变；损坏的 `state.json` 抛 `CHANGESET_STATE_CORRUPT` 且不改写。
6. `renderProposalPrBody` 对表格/换行/反引号做转义与动态围栏。
7. CLI：`--data-dir` 默认 out、`--json`、`--file --out --ids`、二次运行无新提交、pending-only 退出 0 且不建 outDir、缺提案文件退出 0 + `note`、冲突退出 1 且仍输出完整 JSON、提案库损坏退出 1 + JSON 错误、用法错误退出 1、`--help` 退出 0。

本机实测（Windows，Node v26.15.0，git 2.52.0.windows.1）：`node --test tests/proposal-changeset.test.js` → **tests 7 / pass 7 / fail 0 / skipped 0**（约 79 秒，耗时主要在真实 git 进程启动）；全量 `node --test` → **tests 303 / pass 303 / fail 0 / skipped 0，exit 0**（约 94 秒，含本切片 7 个用例）。

### 7. 主线接线建议（本切片未改这些文件）

- **`package.json`**：`scripts` 增加 `"proposals:pr": "node scripts/proposals-pr.mjs"`（可选，也可不加，CLI 可直接 `node scripts/...` 运行）。
- **`src/index.js`**：
  1. `import { createProposalChangeset } from './learning/proposal-changeset.js'`，并把它加入导出（与 `materializeAccepted, MATERIALIZE_KINDS` 同一行）。
  2. `cairnline_proposals`（当前 description 为 `record/list/get/review/status/materialize`）可新增 `changeset` action：`action.enum` 加 `'changeset'`；`description` 追加 `; changeset stages accepted proposals as local git branches + patches + PR bodies in an isolated repo (never pushes, applied stays false)`；`properties` 增加 `ids: { type: 'array', items: { type: 'string' } }`（`outDir` 已有）；`execute` 在 `materialize` 分支旁加：
     ```js
     if (a === 'changeset') {
       if (!args.outDir) throw new Error('cairnline_proposals: changeset requires outDir (isolated staging root, never inside a git work tree)')
       const r = createProposalChangeset(proposals, { outDir: path.resolve(dataDir, String(args.outDir)), ...(Array.isArray(args.ids) && args.ids.length ? { ids: args.ids.map(String) } : {}) })
       return { summary: JSON.stringify({ outDir: r.outDir, repoDir: r.repoDir, counts: r.counts, skipped: r.skipped, items: r.items.map((i) => ({ id: i.id, kind: i.kind, status: i.status, branch: i.branch, commit: i.commit, files: i.files, patchPath: i.patchPath, prBodyPath: i.prBodyPath, reason: i.reason, error: i.error })), applied: false, pushed: false, error: r.error }) }
     }
     ```
     `createProposalChangeset` 是同步的（内部 `spawnSync`），可直接在同步 `execute` 中调用；`outDir` 建议必填（与 `materialize` 一致），相对路径解析到 `dataDir` 下（默认不要指向仓库内路径，否则会被 `CHANGESET_OUTDIR_IN_GIT_REPO` 拒绝）。异常（参数非法/`CHANGESET_OUTDIR_IN_GIT_REPO`/`CHANGESET_STATE_CORRUPT`）直接抛出，由工具层转为错误结果；git 不可用/冲突不抛，体现在返回 JSON 的 `error`/`counts` 里，建议工具层在 `counts.conflict || counts.error || r.error` 时在 summary 中显式标注 `ok:false`。
  3. 保持 `review`、`materialize`、`changeset` 三个 action 相互独立：`review(accept)` 不隐式 materialize/changeset，`materialize` 不建仓库，`changeset` 不依赖 `materialized` 元数据（它总是对 accepted 提案按当前记录确定性生成，并在台账中记录自己的创建结果）。
  4. 可把 `changeset` 视为「本地暂存」能力：默认 tool preset 若不想暴露写盘+建仓库的能力，可只在 full preset 注册（遵循 `src/index.js` 现有 `optionalTools`/preset 机制与 `tests/default-tool-surface.test.js` 的表面断言）。

### 8. 后果

- **正面**：accepted 提案到「可审阅 PR 材料」只差一次人工命令：隔离仓库里一个提案一个分支/提交，补丁可 `git am`，PR 正文含全部溯源与「未自动生效」声明；幂等、冲突保留、失败回滚、git 缺失有结构化错误；不 push、不联网、不碰主仓库与 live 目录；无新增运行时依赖（仅 `node:child_process` 的 `spawnSync`）。
- **负面/遗留风险**：
  - **并发**：同一 `outDir` 上两个进程同时运行没有文件锁；git 自身的 `index.lock` 会让其中一方失败并回滚（报 `error`），但 `state.json` 是读-改-写（tmp+rename），极端并发下可能丢另一方的台账条目（丢台账的分支会在下次运行被报 `conflict`，不会重复提交）。建议人工串行触发；若要并发安全，主线可在调用外层加 ADR-0084 式实例锁或单写者队列。
  - **台账手工维护**：要重新暂存某个提案（记录被改、分支被移走、要换 `branchPrefix`）需人工删 `state.json` 对应 entry、分支、patch、pr-body、artifact 后重跑；工具不提供 `--force`（有意为之，避免静默覆盖）。
  - **硬崩溃窗口**：若进程在 artifact 已写入、分支/台账未完成时被强杀（不可捕获），残留 artifact 带当时 `now` 的 `generatedAt`；下次运行 `now` 不同会让 materializer 报 artifact `conflict`——人工删除残留文件后重跑即可（可捕获的失败均已回滚清理，不会出现）。若强杀发生在「提交已完成、台账未写」之间，重跑会报「分支已存在但未记录」的 `conflict`，人工核对后删除分支或补台账。
  - **暂存工作树只显示当前分支**：仓库平时停在 `main`（空），`outDir/repo` 目录里看不到产物属正常；审阅用 `git show`/`git diff main..<branch>` 或直接看 `outDir/artifacts/` 与 patch。不要直接在 `outDir/repo` 里开发，否则产生未提交改动后新条目会报 `conflict`（有意保护）。
  - **补丁语义**：补丁以暂存仓库的 `main`（空）为基，是「新增文件」的完整内容；`git am` 到真实仓库时路径为仓库根下的 `evals/ skills/ policy/ context/`，若真实仓库同路径已有文件需人工解冲突；补丁不包含把 `applied` 改为 `true` 或注册 eval suite 的逻辑（明确不在范围）。
  - **git 版本**：`git init -b main` 需 git ≥ 2.28，更旧版本会得到 `status:'error'`/`CHANGESET_GIT_FAILED`（模块内报错，不会污染）。提交 hash 依赖 git 版本与对象格式，不保证跨版本可复现；不影响补丁应用。
  - **证据/草稿内容**：PR 正文对提案派生文本做了单行化、表格 `|` 转义、动态长度代码围栏（防提前闭合），但若宿主把 Markdown 渲染为 HTML，仍需宿主自行转义；不要把未审阅的提案正文直接当可信 HTML 嵌入页面。
  - **未接线**：`package.json`、`src/index.js`、`README*`、`docs/m4-gates*` 本切片未改；在主线接线前，`cairnline_proposals` 工具无 `changeset` action，只能通过模块 API/CLI 使用。

## 主线集成注记（2026-12-25 第二轮）

- `package.json` 已加 `proposals:pr`；`src/index.js` 已导出 `createProposalChangeset` 并给 `cairnline_proposals` 增加 `changeset` action（`outDir` 必填、可选 `ids`；返回 counts/items/applied:false/pushed:false/error）；`tests/review-ui-wiring.test.js` 新增插件接线用例（accepted → changeset → 分支/commit/patch/pr-body 存在、重复运行 alreadyCreated、`applied` 保持 false）。全量验证 327/327 通过。
- 仍未做：推远端/开真实 GitHub PR 仍需人工（设计如此）；同 outDir 并发无锁。
