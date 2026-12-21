# ADR-0048：MissionSupervisor 多实例单写者锁（M3 第十七片）

> [English](0048-supervisor-single-writer-lock.en.md) | 中文

- 状态：Accepted；日期：2026-12-20；里程碑：M3 `0.3.0-alpha.0` 进行中

## 实现

- `MissionSupervisor({..., lockFile?})`；`start({..., lockFile?})` 在启动 timer 前：
  - 若配置 lockFile：创建父目录并原子 `mkdir(lockFile)`，写 owner pid 文件；成功后才继续设置 timer；
  - 已被占用（EEXIST）返回 false，不创建/启动 timer；非 EEXIST 错误抛出；
  - timer 创建失败时释放已获取锁。
- `stop()` 清除 timer 并释放锁；非持有者 stop 返回 false，不会删除他人锁。
- 插件 `mission.supervisor.autoStart:true` 默认 lockFile=`<dataDir>/mission/supervisor.lock`（可由 `mission.supervisor.lockFile` 覆盖）；仅 start 成功时注册 `ctx.effect` 释放钩子；被其他实例占锁时静默跳过，不重复启动 timer。
- 锁是 mkdir 原子目录（非租约心跳）；不自动清理陈旧锁目录（进程崩溃后需人工/未来 stale 处理）。
- 证据：`tests/supervisor-lock.test.js` 2/2（首个 start 获取锁/owner pid；第二个 start=false 且 stop 不影响持有者；stop 后释放可被下一个获取；无 lockFile 保持旧行为）；`tests/supervisor-autostart.test.js` 2/2；全仓库测试 155/155。

## 未实现

- 陈旧锁崩溃恢复/租约心跳；通用任务板/账本跨进程锁；自包含容器后端/实际容器执行/adapter；本地小模型随包嵌入；完整并行修复端到端验收。
