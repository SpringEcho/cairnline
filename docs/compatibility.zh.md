> [English](compatibility.md) | 中文

# 兼容性

Cairnline 是 DSH 的下游 bundle。本页记录了每个 Cairnline 版本已验证的 DSH 版本和平台。

## DSH 兼容性矩阵

| Cairnline | DSH | 状态 | 备注 |
|---|---|---|---|
| M0（仅文档） | `@deepseek-ai/dsh` 0.3.0-rc.2 | 设计基线 | 无运行时代码；DESIGN.md 中引用的缺陷和接缝均属于此版本 |
| M1 `0.1.0-alpha.0` | `@deepseek-ai/dsh` 0.3.0-rc.2 | 本地已验证 | 隔离的无头 profile 启动 + 回环 mock-LLM 运行；从本地目录应用插件，写入账本，请求头中可见渐进式工具限制。CI 冒烟工作流待定。 |
| M1.1 `0.1.1-alpha.0` | `@deepseek-ai/dsh` 0.3.0-rc.2 | 本地已验证 | 事故修复后的实时 Web profile：fail-open 拒绝列表、会话总计 + 辅助子项汇总、手动预算管理恢复。推送后 CI 验证在 GitHub Actions 中跟踪。 |
| M2 `0.2.0-alpha.0` | `@deepseek-ai/dsh` 0.3.0-rc.2 | 本地已验证 | 真实 DSH 无头宿主强杀恢复冒烟测试，使用本地 bundle + 确定性回环提供方（`scripts/m2-recovery-smoke.mjs`，PASS 9/9）；完整测试套件 106/106。 |
| M3 `0.3.0-beta` | `@deepseek-ai/dsh` 0.3.0-rc.2 | 有条件关闭 | QEMU microVM 容器后端/真实冒烟测试、离线安装器/洁净室（同一主机）、4 worker 容器并行修复 PASS 8/8、重启 PASS 10/10、神经本地模型、冲突/HITL、实例锁；第二台物理洁净机器推迟。参见 [m3-acceptance.md](m3-acceptance.md)。 |
| M4 `0.4.0-alpha.0` | `@deepseek-ai/dsh` 0.3.0-rc.2（开发中） | 进行中 | MemoryService + multilingual-e5-small INT8 ONNX + SQLite FTS5、提案、回归门禁、TieredModelRouter、memcore 桥接、自适应编排路由 + BestOfNExecutor + 验证器驱动重试（ADR-0093/0094/0097/0098 真实 p<1 仓库 A/B）、敏感文件/shell-SSRF 守卫加固（ADR-0091/0096 追加）、真实 DeepSeek 聊天 + 百炼嵌入冒烟测试、记忆/提案工具。 |

策略：在 DSH rc 期间，每个 Cairnline 版本固定精确的已验证版本；仅在 CI 验证后才放宽范围。启动时缺失接缝或版本不匹配会被明确报告（降级或拒绝加载），而不是在运行时失败。

## 平台支持

| 平台 | M1 目标 | M3/M4 目标 | 备注 |
|---|---|---|---|
| Windows (x64) | 一等支持 | 一等支持 | 开发者主要环境。QEMU microVM 容器后端（TCG，无需 Docker/WSL/管理员）通过发布 zip/离线安装器配置；e5-small ONNX 和 onnxruntime-node 在此测试。DSH 沙箱部分支持；容器是默认隔离方式。 |
| Linux (x64, glibc) | CI 目标 | 一等支持 | 容器后端使用主机上可用的平台虚拟化原语 |
| macOS (arm64/x64) | 尽力支持 | 若隔离原语可用则支持 | 每个版本在发布说明中报告 |

## “已验证”的含义

- CI 冒烟：安装固定版本的 DSH，将 Cairnline bundle 加载到一次性 profile 中，运行最小任务夹具。
- 兼容性针对 Cairnline 使用的接缝进行验证：工具管道钩子、代理生命周期事件、压缩后端、token 计量提供方、子代理提供方、审批、沙箱、客户端槽位。
- 不执行也不需要就地修改已安装的 DSH 文件。

## 我们围绕其设计的已知上游约束

- DSH 压缩无法缩减系统提示 / 工具模式 / 前缀；我们的上下文编译器会显式为其做预算。
- DSH `TokenMeter` 使用固定的每 token 4 字符启发式；我们按路由注册精确的分词器提供方。
- DSH 作业是进程本地的；Cairnline 使用自己的持久事件日志和租约。
- DSH 审批是一次性的且不携带工具参数；Cairnline 的策略层添加了带作用域、可撤销的授权。
- DSH 沙箱仅限文件写入且 Windows 上的执行是部分的；Cairnline 添加了策略守卫（网络、凭据）以及从 M3 开始的容器后端。
