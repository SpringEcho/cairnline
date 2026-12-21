# ADR-0050：Supervisor 锁心跳刷新（M3 第十九片）

> [English](0050-supervisor-lock-heartbeat.en.md) | 中文

- 状态：Accepted；日期：2026-12-20；里程碑：M3 `0.3.0-alpha.0` 进行中
- `MissionSupervisor.tick` 若当前持有锁（`_heldLock`），每次 tick 更新锁目录 mtime（`fs.utimesSync`）作为心跳，使长运行持有者不会被 `lockStaleMs` 误判为崩溃陈旧锁；锁已被外部移除时忽略错误。
- 证据：`tests/supervisor-lock.test.js` 4/4（新增：将持有锁 mtime 调旧后 tick 刷新 mtime > before；竞争 supervisor 仍被拒；stop 释放）；全仓库测试 157/157。
- 未实现：锁内 owner pid 存活检查/租约续期协议；通用任务板/账本锁；自包含容器后端/执行/adapter、本地小模型随包嵌入、完整并行修复端到端验收。
