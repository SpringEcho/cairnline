# M3 验收报告（`0.3.0-beta`）

> **模型自述（外部不信任）**：本页的状态、验收与“已完成/PASS”结论是我（模型）的第一人称自述，不是独立外部审计结论。外部读者不应直接信任这些自述；请以 git 提交、CI 运行日志、可复现命令及原始报告为准。

日期：2026-12-20

## 结论

M3 的持久工作流、并行 worktree 隔离与合并队列、非 DSH worker（CLI/容器）、真实 QEMU microVM 容器后端、本地小模型真实推理、冲突 mission 驱动 + HITL 通知、dataDir 通用实例锁与重启续跑综合验收均已完成并提交。ADR-0065–0067 已补：QEMU runtime 默认隔离接入/离线安装器、同机 clean-room 离线安装验收 PASS 6/6（fresh home/cache/temp、sanitized PATH 无 docker/qemu、真实 QEMU smoke）、外部 API 真实 HTTP loopback adapter 验收 PASS 5/5。**另一台物理干净机器安装测试仍是用户暂缓项**；真实第三方 provider 无可用 key 未调用（外部依赖）。

## 主要验收证据

| 项 | 证据 | 结果 |
|---|---|---|
| 并行 DAG driver | `tests/parallel-driver.test.js` | PASS |
| worktree + MergeQueue + 锁 | `tests/worktree-merge.test.js`、`merge-lock.test.js`、`merge-persistence.test.js`、`merge-escalation.test.js` | PASS |
| 并行修复（确定性进程内 worker/evaluator） | `evals/reports/m3-parallel-repair.*` | PASS 10/10 |
| CLI worker / env 白名单 | `tests/cli-adapter*.test.js` | PASS |
| QEMU microVM 真实容器执行 | `tests/qemu-container.test.js`、`evals/reports/m3-qemu-container.*` | 单测/真实 6/6 PASS |
| 离线 bundle / release zip | `evals/reports/m3-qemu-container-offline.*`、`m3-qemu-release*.{json,md}` | 构建校验+解压目录真实 QEMU 6/6 PASS |
| worktree 快照往返 | `evals/reports/m3-qemu-worktree.*` | PASS 4/4 |
| 容器版并行修复（4 真实 microVM workers） | `evals/reports/m3-qemu-parallel-repair.*` | PASS 8/8 |
| 本地小模型真实 CPU 推理 | `tests/local-model.test.js`、`evals/reports/m3-local-model.*` | 单测 3/3 / smoke 5/5 PASS |
| 冲突 mission 真实驱动 + HITL 通知 | `tests/conflict-mission-drive.test.js`、`tests/dashboard-hitl.test.js` | PASS |
| dataDir 实例锁/租约/fencing | `tests/instance-lock.test.js` | PASS 2/2 |
| M3 重启续跑综合验收 | `evals/reports/m3-restart-resume.*` | PASS 10/10 |

## 已知边界与暂缓项

- **暂缓（用户指示）**：另一台全新无缓存、无网络、无 QEMU/Alpine 的干净机器安装验收；本机 release zip 从全新解压目录真实启动已验证。
- QEMU microVM 是比进程沙箱更强的隔离容器，但不是 OCI/Docker 镜像；guest worker 仍为 root（无盘、`-nic none`、256MB 隔离 VM 内）。
- 运行时资产（QEMU 11.2、Alpine 3.25、llama.cpp b13547、TinyStories-260K、M4 起 multilingual-e5-small INT8 ONNX）体积大，按脚本 SHA-256 provisioning 到运行目录，不提交 git。
- M3 阶段本地小模型为 TinyStories-260K（真实 GGUF 但非指令跟随助手）；**M4 已升级默认神经嵌入为 multilingual-e5-small INT8 ONNX（ADR-0073）**。真实外部 provider 已于 2026-12-21 通过 DeepSeek chat + 阿里云百炼 text-embedding-v3 smoke PASS 2/2（ADR-0074，凭据仅环境变量）。
- 冲突 mission 真实完成/通知不会自动 resolve escalation 或代解 git 合并冲突；escalation 仍由真实 resolver/人工 dashboard 处理。
- 通用实例锁要求所有写入通过插件 apply 或显式 `acquireInstanceLock`；裸脚本/测试直接打开 store 不自动加锁；fencing token 未在每条 JSONL append 强制校验。

| QEMU 默认隔离接入 + 离线安装器 | `docs/adr/0065-qemu-runtime-install-wiring.md`、`tests/qemu-isolation-wiring.test.js` 2/2 | PASS |
| 干净环境离线安装验收 | `evals/reports/m3-clean-room-install.*` | PASS 6/6（同机 clean-room） |
| 外部 API adapter 验收 | `evals/reports/m3-external-api.*` | PASS 5/5（loopback；真实 provider 无 key） |

## 更新的暂缓/边界

- 第二台物理干净机器安装测试：用户暂缓；同机 clean-room 已通过，不能冒充第二台机器。
- 真实第三方 API：2026-12-21 已用临时环境变量 key 实测 DeepSeek chat + 百炼 embedding PASS（ADR-0074）；key 已按要求不写入仓库/报告，用户计划销毁。
- QEMU runtime 安装到 `C:/Users/Fancy/.dsh/cairnline/runtime/qemu-container`，local model 到 `.../runtime/local-model`，M4 embedding 到 `.../runtime/embedding-model/e5-small`；资产由 release zip/provisioning 外置交付，不提交 git。
