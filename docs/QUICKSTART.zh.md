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
