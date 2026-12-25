# 快速开始

> [English](QUICKSTART.md) | 中文

## 一条命令安装并启用

```powershell
git clone https://github.com/SpringEcho/cairnline.git
cd cairnline
npm run onboard
```

`npm run onboard` 会为默认 `web` profile 完成整套安装与启用：

1. 检查 Node（`>=24.22.3`）；缺少 npm 依赖（`onnxruntime-node`、`@huggingface/tokenizers`）时自动执行 `npm ci`；
2. 查找 DSH；缺失时安装固定版本 `@deepseek-ai/dsh@0.3.0-rc.2`；
3. 初始化 profile，并把本地 Cairnline bundle 加入 profile（`dsh plugin --profile web add .`）；
4. 缺少运行时资产时自动 provisioning 到 `$DSH_HOME/cairnline/runtime/`：
   - QEMU microVM 运行时（QEMU + Alpine minirootfs，SHA-256 固定）
   - multilingual-e5-small INT8 ONNX 嵌入模型
   - 可选的本地 TinyStories 生成模型
5. 运行 `doctor`，明确报告仍然缺少的条件。

非默认 profile 或部分 provisioning：

```powershell
npm run onboard -- --profile work
npm run onboard -- --skip-qemu        # 容器隔离会显式 blocked，直到完成 provisioning
npm run onboard -- --skip-embedding   # 记忆嵌入会显式报 EMBEDDING_MODEL_UNAVAILABLE
```

若 Cairnline 以包形式安装，也可使用 `cairnline onboard` / `cairnline doctor`。

## 离线社区发行包（Windows x64）

离线/干净机器安装：下载 `cairnline-community-<version>-win-x64.zip`，解压后进入目录执行：

```powershell
powershell -ExecutionPolicy Bypass -File .\install.ps1 -Profile web
```

安装脚本会执行 `npm install -g cairnline-bundle-<version>.tgz` 和 `cairnline onboard --offline-bundle .\runtime-assets`；运行资产无需联网，因为包内已包含 QEMU runtime、e5-small 嵌入模型和可选本地模型。可用 `npm run release:community` 在本地重新构建发行包。

## 检查健康状态

```powershell
npm run doctor
npm run doctor -- --json
```

`doctor` 检查：Node 版本、DSH 安装、npm 依赖、profile、已关联的 Cairnline bundle、QEMU runtime manifest/文件、嵌入模型文件、可选本地模型。

## 首次使用

onboarding 完成后，profile 中即可使用 Cairnline 工具：

- `cairnline_workflow` — mission create/plan/arm/start/claim/submit/evaluate/status
- `cairnline_memory` — remember/recall/forget/consolidate/review/status
- `cairnline_proposals` — 失败 → 提案评审
- `cairnline_compact` — 结构化 mission compaction 摘要
- `cairnline_dashboard` — dashboard 状态 JSON
- `cairnline_isolation` — 容器隔离策略/状态

记忆示例：

```text
在 project memory 中记住：release code 是 BLUE-42。
```

新会话中：

```text
从 project memory 回忆 release code。
```

## onboarding 后的默认配置

- 数据目录：`$DSH_HOME/cairnline/`（默认 `~/.dsh/cairnline`）
- QEMU runtime：`$DSH_HOME/cairnline/runtime/qemu-container`
- 嵌入模型：`$DSH_HOME/cairnline/runtime/embedding-model/e5-small`
- 本地生成模型：`$DSH_HOME/cairnline/runtime/local-model`
- 默认隔离：`mission.isolation.mode = container`；runtime 缺失/校验失败时显式 blocked
- 默认本地嵌入：`memory.embedding.provider = neural-local`

更多细节见 [README](../README.md)、[m3-acceptance.md](m3-acceptance.md)、[m4-gates.md](m4-gates.md)、[阶段 3 benchmark 门禁](adr/0081-benchmark-stage3-gate-baseline.md)。

## 工具面 preset 与 provider 路由

默认 `preset` 为 `lean`，控制常驻工具面：

| preset | 工具 |
|---|---|
| `minimal` | 仅核心 Cairnline 工具（`tool_search`、`tool_activate`、`budget`、`mission`、`workflow`） |
| `lean`（默认） | 核心 + `cairnline_memory`（常驻，可发现可调用） |
| `balanced` | 核心 + `cairnline_memory` + `cairnline_compact` |
| `full` | 全部 M4 工具（`memory`、`compact`、`proposals`、`dashboard`、`isolation`） |

`lean` 下 `cairnline_memory` 默认常驻，跨会话记忆无需额外配置；需要 `cairnline_compact` 时显式设置 `preset: balanced`。真实 headless mock A/B（`evals/reports/ab-mock-after-overhead.md`）中，`lean` 默认档为 25 个常驻工具 / 5064 估算 schema tokens（vanilla 24 / 5318），比旧记录 29 / 5456 少 4 个工具、392 tokens。在 `cairnline` 配置中设置 `preset: full` 可暴露全部 M4 工具。分层模型路由默认**关闭**（`modelRouting.enabled: false`），避免改写其他 provider 的模型；需要时用你自己的 provider/tiers 显式开启：

```yaml
- id: cairnline
  config:
    preset: full
    modelRouting:
      enabled: true
      provider: deepseek-official
      defaultTier: standard
      tiers:
        strong: { provider: deepseek-official, model: deepseek-v4-pro }
        standard: { provider: deepseek-official, model: deepseek-flash }
        cheap: { provider: deepseek-official, model: deepseek-flash }
```

## Auto-Pilot（L1）

Cairnline 现在会在本地检测长任务 prompt（不额外调用模型），并自动创建持久 mission 计划：

```yaml
autoPilot:
  mode: assist   # 默认：自动生成计划，只需回复一次“确认执行”
  # mode: auto   # 创建后立即 arm/start
  # mode: off    # 关闭自动检测
  concurrency: 2
  maxSteps: 30
  provider: spawn
  worktree: true
  targetBranch: cairnline/autopilot
  repoDir: ''   # 可选，默认 DSH 进程 cwd
```

`assist` 模式下，通知会列出自动生成的 `analyze → implement → verify` 计划和 mission id；回复 `确认执行` 即 arm/start，不理会则继续直接路径。`auto` 模式会立即 arm/start。启动后由 **L2 Auto-Pilot** 异步通过 DSH subagent worker + 独立 evaluator 驱动整个 DAG（并发/最大步数见配置），自动记录 attempt/evaluation/retry/proposal，并把运行遥测写入 `$DSH_HOME/cairnline/autopilot/runs.jsonl`。若 DSH subagents 服务不可用，runner 会记录 `run.skipped` 并保留 mission 供手动处理，不阻塞对话。

`worktree: true`（默认）且宿主是 git 仓库时，每个 task attempt 都有独立的 `cairnline/wt-*` 分支/worktree；依赖任务以父任务 commit 为 base；evaluator 在 worker 的 worktree 中运行并必须引用真实测试输出/diff/hash 证据；通过的 leaf 分支经由 `MergeQueue` 集成到 `targetBranch`（默认 `cairnline/autopilot`，不会改动你当前 checkout 的分支）。非 git 工作区会记录 `worktree.disabled` 并退回共享 cwd。mission 预算限制来自 `autoPilot.maxTokensIn/maxTokensOut/maxCostMicros` 与 `maxAttempts`。
