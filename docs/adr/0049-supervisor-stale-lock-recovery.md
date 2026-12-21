# ADR-0049：Supervisor 锁陈旧目录回收（M3 第十八片）

> [English](0049-supervisor-stale-lock-recovery.en.md) | 中文

- 状态：Accepted；日期：2026-12-20；里程碑：M3 `0.3.0-alpha.0` 进行中
- `MissionSupervisor` 新增 `lockStaleMs`（默认 60000）。`start` 创建锁目录遇 `EEXIST` 时检查 mtime：`now - mtime > lockStaleMs` 视为崩溃遗留，删除并重新 mkdir 获取；否则返回 false 尊重持有者。owner pid / finally stop 语义不变。
- 证据：`tests/supervisor-lock.test.js` 3/3（新增：旧锁目录被回收并获得 owner；新鲜锁目录被尊重 start=false）；全仓库测试 156/156。
- 未实现：租约心跳/主动续租（仅 mtime 判断）；通用任务板/账本锁；自包含容器后端/执行/adapter、本地小模型随包嵌入、完整并行修复端到端验收。
