# ADR-0047：插件 opt-in supervisor 自动定时器 + 生命周期释放（M3 第十六片）

> [English](0047-plugin-supervisor-autostart.en.md) | 中文

- 状态：Accepted；日期：2026-12-20；里程碑：M3 `0.3.0-alpha.0` 进行中

## 实现

- `config.mission.supervisor = {autoStart:false, intervalMs:30000}`（默认关闭，保持既有行为）。
- 插件 `apply` 在 MissionRuntime/启动恢复后：仅当 `mission.supervisor.autoStart===true` 时创建 `MissionSupervisor({runtime})`，用 `intervalMs`（默认 30000ms）调用 `start()`；并通过 `ctx.effect(() => () => supervisor.stop())` 注册释放钩子，插件 dispose/重载时清理 timer。
- 定时器仍为 unref；supervisor tick 只做 recoverOrphans、预算恢复 resume、可选 worktree prune（若配置）与无 worker 时不驱动；不会自动配置 worker/evaluator。
- 证据：`tests/supervisor-autostart.test.js` 2/2（默认与显式 false 不新增 timer effect；true 时新增一个可释放 timer effect 并干净 dispose）；全仓库测试 153/153。

## 未实现

- 多实例单写者锁（两个 Host 同时 autoStart 仍可能并行 tick）；定时器不自动带 worker/evaluator 驱动任务；自包含容器后端/实际执行/adapter、本地小模型随包嵌入、任务板跨进程锁、完整并行修复端到端验收仍待做。
