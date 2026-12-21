# ADR-0038：MergeQueue 跨进程单写者锁 + 锁内重载（M3 第七片）

> [English](0038-merge-queue-file-lock.en.md) | 中文

- 状态：Accepted；日期：2026-12-20；里程碑：M3 `0.3.0-alpha.0` 进行中

## 实现（`MergeQueue`，`src/mission/worktree.js`）

- 构造选项新增 `lockTimeoutMs`（默认 3000）、`lockStaleMs`（默认 60000）；`queueFile` 时锁路径 `<queueFile>.lock`。
- 锁使用原子 `mkdir` 目录（内含 owner pid 文件）；已存在时若 mtime 超过 `lockStaleMs` 视为崩溃遗留并清理后重试；否则等待至超时抛 `QUEUE_LOCKED`。
- 写路径全部持锁：
  - `enqueue`：同步锁（Atomics.wait 短轮询）；锁内 `_reload()` 从磁盘加载最新 queue/integrated/history → 幂等去重 → 追加 → `_save()` → 释放锁；避免多个实例用陈旧内存覆盖彼此。
  - `processNext`：异步锁（setTimeout 轮询等待释放）；锁内 `_reload()` → 执行 merge/冲突处理 → `_save()` → 释放锁；`drain` 仍按 FIFO 并遇冲突停止。
- 释放锁在 finally 中，异常/冲突/成功都会释放；无 queueFile 时保持进程内行为。

## 证据

- `tests/merge-lock.test.js` 4/4：过期锁清理并成功入队后释放；新鲜锁导致 enqueue `QUEUE_LOCKED`、释放后可入队；两个陈旧实例各自 enqueue 后文件保留两项（锁内 reload 不丢）；processNext 等待持锁 50ms 后释放并完成合并。
- `evals/suites/m3-merge-lock.mjs` → `evals/reports/m3-merge-lock.{json,md}` 4/4；全仓库测试 132/132。

## 未实现

- 锁仅覆盖 MergeQueue（任务板/账本/其它文件无通用跨进程锁）；锁 owner 崩溃依赖 mtime 过期而非租约心跳；无文件系统原子 rename 以外的崩溃一致性证明；
- 自包含容器运行时/镜像交付与实际容器执行/adapter、本地小模型嵌入+外部 API、冲突任务/HITL 自动编排、定期 prune 调度仍待做。
