# ADR-0063：dataDir 通用单写者实例锁 + 租约/fencing（M3 一致性收口）

> [English](0063-general-instance-lock.en.md) | 中文

- 状态：Accepted；日期：2026-12-20；里程碑：M3 `0.3.0-beta`

## 实现

- `src/core/instance-lock.js`：`acquireInstanceLock({dataDir,lockDir?,name?,pid?,now?,staleMs?,samePidTakeover?})`
  - 目录锁 `<dataDir>/.locks/instance.lock`，内含 `owner.json`（token/pid/hostname/acquiredAt/heartbeatAt/purpose）；
  - 原子 `mkdir` 抢占；已存在时读 owner/mtime：超过 staleMs 才可回收（崩溃恢复）；同进程热重载显式 `samePidTakeover:true` 安全接管；
  - 返回 handle：`token`/`fencingToken`、`heartbeat()`（刷新 owner + 目录 mtime）、`assertHeld()`（丢失抛 `INSTANCE_LOCK_LOST`）、`owns()`、`release()`（只有 token 仍是 owner 才删除，旧 handle 不会误删新锁）；
  - 跨进程冲突抛 `INSTANCE_LOCKED`，附 owner 信息。
- 集成 `src/index.js` apply：默认 `mission.instanceLock.enabled=true`（staleMs 120000），在任何 ledger/runtime 打开前获取 dataDir 锁；`ctx.effect` 清理释放；`agent/pre-step` 钩子刷新 heartbeat；配置可 `mission.instanceLock.enabled:false` 关闭。
- 作用：保护同一 dataDir 下 MissionRuntime `mission/events.jsonl`、BudgetLedger `ledger/events.jsonl`、`missions.json`、token calibration 等全部持久状态的单写者；MergeQueue 自有 queueFile 锁、Supervisor 自有锁保持独立。
- 证据：`tests/instance-lock.test.js` 2/2（互斥 INSTANCE_LOCKED、过期回收、同 pid 接管旧 handle 不误删、heartbeat、锁丢失 INSTANCE_LOCK_LOST）；已有 `startup-recovery.test.js`/`supervisor-autostart.test.js` apply 路径保持通过（合计 7/7）。

## 范围

- 所有 MissionRuntime/ledger 写入路径必须经插件 apply 或显式持有 `acquireInstanceLock`；直接绕过插件构造裸 `MissionRuntime` 的脚本/测试不会自动获得锁。
- 锁是 dataDir 级别；远端共享文件系统/网络盘需要底层原子 mkdir/rename 支持。fencing token 供上层校验锁持有，不是数据库事务 ID；未在每条 JSONL append 上强制校验。
