# ADR-0084：Fencing 强制校验与裸打开 runtime 的实例锁覆盖

> 中文

- 状态：Accepted
- 日期：2026-12-25
- 里程碑：M4（`0.4.0-alpha.0`，可靠性与单写者加固）

## 背景

ADR-0063 引入 dataDir 级实例锁后留下两条已知边界（见 `docs/m4-gates.md` 与 wiki）：

1. **fencing 只是约定**：`MissionRuntime` 只在 `heartbeat`/`submitAttempt`/`failAttempt`/`recordEvaluation` 里零散比较 `epoch`，`bindAttemptSession`、`attempt.heartbeat`/`attempt.session_bound`/`evaluation.recorded` 等事件不带 epoch，且校验发生在若干状态判断之后；`JsonlLog.append` 本身不做任何 token 校验，任何拿到 `runtime.log` 的调用方（含共享同一日志的 `EffectLedger`）都能直接写入过期 attempt 的事件。错误码也不统一（`FENCED` 与状态类错误混用）。
2. **单写者只是建议**：通用实例锁只在插件 `apply()`（`src/index.js`）获取。裸脚本/测试直接 `new MissionRuntime({ file })` 写入时完全不加锁；多进程同时打开同一 JSONL 时，两个写者各自按缓存的 `lastSeq` 追加，会产生重复 seq/交错行。

约束与相关力量：

- `epoch` 是 **task 级** 的：`claimTask` 用 `task.attemptCount + 1` 作为新 attempt 的 epoch；重试/恢复不会直接 bump epoch，而是产生新 attempt（新 attemptId + 下一个 epoch）。并行 driver 的多个任务各自从 epoch 1 开始，不能用全局单调 token。
- `recoverOrphans` 只把过期 attempt 标为 `orphaned` 并让任务回到 `ready`；真正作废旧 epoch 的是下一次 `claimTask`。
- 既有日志（旧版本写入、事件缺 `epoch`/`fencing` 字段）必须可被新运行时重放。
- dashboard（`scripts/dashboard.mjs`）与只读投影会在插件持锁时直接 `new MissionRuntime({ file })` 并只读查询，不能被锁卡死；同进程热重载/同文件重开（`tests/mission.test.js`、`startup-recovery.test.js`）需要同 pid 接管语义。
- 归属范围仅限 `src/mission/runtime.js`、`src/core/jsonl-log.js`、`src/core/instance-lock.js` 及测试/ADR；`src/index.js`、`src/config.js`、`src/ui/*`、`scripts/*` 不动。

## 选项

- **选项 A：只补文档/继续建议式**。优点：零风险；缺点：两条边界原样保留，过期 worker 与多写者仍可污染事件日志。否决。
- **选项 B：在 `JsonlLog` 维护全局单调 fencing token，每次 append 都校验当前持锁 token**。优点：语义最强；缺点：与 task 级并行 epoch 冲突，日志成为数据库事务日志，旧日志无法重放，且需要改所有日志使用方（ledger/grants/policy），超出本切片文件范围。否决。
- **选项 C（采纳）：task 级 attempt epoch 作为 fencing token，在 runtime 写入入口 + 共享日志写守卫生效；实例锁在首次落盘写入时惰性获取，锚定在 JSONL 所在目录**。优点：贴合既有 claim/retry/recover 语义，旧日志兼容，纯读/仪表盘零阻塞，同 pid 热重载兼容；缺点：锁粒度到日志目录，跨模块（ledger/grants/policy 等独立 `JsonlLog`）仍依赖插件级锁；`effect.*` 事件只受锁保护、不做 epoch 校验。

## 决定

### 1. Fencing：统一错误码 `FENCING_REJECTED`

- 全库唯一错误码 `FENCING_REJECTED`（运行时导出常量 `FENCING_REJECTED`），取代此前的 `FENCED`。结构化字段：`code`、`reason`、`operation`、`attemptId`、`taskId`、`missionId`、`suppliedEpoch`、`currentEpoch`（attempt 自身 epoch）、`latestEpoch`（task 当前 `attemptCount`）。
- `reason` 取值：`missing-epoch`、`epoch-mismatch`、`stale-attempt`、`unknown-attempt`、`unknown-task`、`task-mismatch`、`mission-mismatch`、`malformed-event`。
- 校验规则（`_assertAttemptFence`）：
  1. `epoch` 缺失/`null` → `missing-epoch`（`bindAttemptSession` 为兼容 `DshSubagentWorkerAdapter` 允许省略 epoch，但下面的过期校验仍生效）；
  2. `Number(epoch) !== attempt.epoch` → `epoch-mismatch`；
  3. `attempt.epoch < task.attemptCount`（task 已发出更新 epoch）→ `stale-attempt`。
- 覆盖的 worker/attempt 驱动入口：`heartbeat`、`bindAttemptSession`、`submitAttempt`、`failAttempt`、`recordEvaluation`。fencing 校验先于状态/任务检查执行，过期 token 即使任务已完成/取消也报 `FENCING_REJECTED`；校验失败时不写日志、不改内存投影。
- `recoverOrphans`、`cancelMission` 属系统操作，不要求调用方提供 epoch，但它们写入的事件同样带被操作 attempt 的 epoch 并通过 append 守卫（否则拒绝，不落盘）。
- **append 守卫**：`MissionRuntime._append` 与安装在共享 `JsonlLog` 上的写守卫 `_beforeLogWrite` 都会对 attempt 作用域事件重做校验（`attempt.started|heartbeat|session_bound|submitted|failed|orphaned|cancelled`、`task.verifying`、`evaluation.recorded`）。`attempt.started` 必须等于 `task.attemptCount + 1`；其余事件必须引用存在的 attempt，`epoch` 等于该 attempt 的 epoch 且未被 task 的新 epoch 超越，`taskId`/`missionId` 若出现必须匹配。直接 `runtime.log.append(...)` 的绕过路径同样会被拒绝。
- **事件字段**：上述事件统一记录 `epoch` 与 `attemptId`（`task.verifying`、`evaluation.recorded`、`attempt.session_bound`、`attempt.heartbeat`、`attempt.cancelled` 为本次补齐；`evaluation.recorded` 同时带 `taskId`）。字段只增不改；`_apply` 重放不校验 epoch，旧日志（缺 `epoch` 的 heartbeat/session_bound/evaluation 等）原样可重放、可继续追加新事件。
- **并行与恢复语义不变**：epoch 仍按 task 独立编号；`recoverOrphans` 仍只 orphan；下一次 `claimTask` 产生新 attemptId + epoch+1，此后旧 attempt 的任何写入都是 `stale-attempt`；orphan 后尚未重新 claim 的窗口内，旧 attempt 的 epoch 仍等于 `task.attemptCount`，写入由状态检查拒绝（`ATTEMPT_NOT_ACTIVE`），不改变任何状态。

### 2. 实例锁：裸打开 runtime 默认受单写者约束

- `MissionRuntime` 新增选项：`dataDir`、`lock`（默认 `true`；`lock:false` 显式退出）、`lockDir`、`lockName`（默认 `runtime`）、`lockStaleMs`（默认 `120000`）、`samePidTakeover`（默认 `true`）、`readOnly`（默认 `false`）。
- **惰性获取**：构造/重放阶段绝不取锁；第一次需要落盘的写入（任何 `_append`，含 `recoverOrphans`/`cancelMission`，以及共享日志上的 `effect.*`）才调用 `acquireInstanceLock`。
- **锁位置**：有 JSONL 日志时为 `<日志所在目录>/.locks/runtime.lock`；没有日志但给了 `dataDir` 时为 `<dataDir>/.locks/runtime.lock`；纯内存 runtime 不加锁。插件运行时因此持两把锁：`src/index.js` 的 dataDir 级 `instance.lock`（未改动）与本 runtime 在 `mission/.locks/runtime.lock` 的日志锚定锁；裸脚本只开同一 `events.jsonl` 写时与后者互斥。
- **每次写前复验**：`_touchWriter` 对已持有的 handle 调用 `assertHeld()`（owner.json token 必须仍是自己），并按 `min(10s, lockStaleMs/3)` 节流 `heartbeat()` 刷新 mtime；锁目录被删除/被同 pid 接管后下一次写入抛 `INSTANCE_LOCK_LOST`，不落盘、不改内存，也不会静默重新抢锁。首次获取时其他 pid 持有则抛 `INSTANCE_LOCKED`（带 `owner`、`lockPath`），同样零污染。
- **同 pid 语义**：`samePidTakeover:true` 保留同进程热重载与同文件重开兼容——第二个同 pid 写入者接管后，旧 handle 立即失效，其下一次写入 `INSTANCE_LOCK_LOST` 且不能删除新锁。跨 pid 始终互斥（除非超过 `lockStaleMs` 的陈旧锁被回收）。
- **只读不被阻塞**：所有查询方法不碰锁；`readOnly:true` 的运行时（或 `lock:false`）可在外来写者持锁时构造并重放；`readOnly:true` 下任何写入（含直接 `log.append`）抛 `READ_ONLY`。`scripts/dashboard.mjs` 的 `new MissionRuntime({ file })` 仍无需修改。
- **生命周期**：新增 `close()`（幂等，释放锁；之后写入抛 `RUNTIME_CLOSED`）与 `Symbol.dispose`。`instance-lock.js` 维护本进程持有 handle 表、在正常进程退出时释放，并导出 `releaseAllInstanceLocks()`；`owner.json` 写入改为 tmp+rename 原子替换，避免并发读到半截 JSON；导出 `INSTANCE_LOCK_LOST_CODE`。

### 3. `JsonlLog` 的纵深防御

- 新增构造选项 `guard` 与 `setWriteGuard(fn)`；`append()`/`replaceAll()` 在写文件前调用守卫，守卫抛错时文件与内存缓存均不变。`MissionRuntime` 在构造时把 `_beforeLogWrite` 装到其日志上，因此共享同一日志的 `EffectLedger` 的 `effect.*` 写入也受锁所有权与只读约束（`effect.*` 不做 epoch 校验，见遗留风险）。
- `append()` 记录自身加载/写入后的文件字节数 `_diskSize`；若落盘前发现磁盘大小已变化（另一个写者或第二个日志实例写入），抛 `JSONL_CONCURRENT_WRITE`（带 `expectedSize`/`actualSize`/`lastSeq`），不写、不改缓存。这是对 `lock:false` 或绕过锁的第二个写者的兜底检测，不替代锁。

### 4. 强制范围与仍需显式保证的路径

- 已强制：`MissionRuntime` 经由自身方法或共享日志的全部 attempt 作用域事件（fencing + 锁）；同一 JSONL 的所有 `append`（锁 + 写守卫 + 并发写检测）；`EffectLedger` 共享 runtime 日志时的写入（锁 + 只读）；进程内同 pid 接管与跨 pid 互斥。
- 仍需显式/未覆盖：`BudgetLedger`、`GrantStore`、策略审计等**独立 `JsonlLog`** 的裸写者仍只受插件 `apply()` 的 dataDir 级 `instance.lock` 保护（本切片未改这些模块与 `src/index.js`）；`effect.*` 事件仅锁保护、不校验 attempt epoch（迟到的 `effect.committed` 在 orphan 后仍需落账）；`MissionSupervisor` 的 `lockFile` 与 `MergeQueue` 的 queueFile 锁保持各自独立；同 pid 内两个 runtime 同时写入是"后写者接管、先写者失效"，不是排队；插件 `ctx.effect` 清理目前只释放 `instance.lock`（`src/index.js` 不在本切片范围，未调用 `runtime.close()`），因此插件 dispose 后同一进程的 runtime 日志锁要等进程退出钩子、同 pid 接管或 `lockStaleMs`（默认 120s）过期才被跨进程回收；锁依赖本地文件系统的原子 `mkdir`/`rename`，网络盘不保证。

## 后果

- 正面：过期 worker/epoch 无法再污染任务状态与 JSONL（无论走 runtime 方法还是直接 `log.append`）；裸开 `MissionRuntime` 写同一日志文件默认互斥；只读投影/仪表盘不被锁卡死；旧日志完全兼容；同进程热重载与既有测试模式保持兼容；`mission.test.js` 中 3 处旧断言由 `FENCED`/宽松匹配收紧为 `FENCING_REJECTED`（另 1 处保留 `FENCING_REJECTED || ATTEMPT_NOT_ACTIVE` 的恢复窗口语义）。
- 负面：模块直接 `append` 共享日志的行为被日志守卫拦截（符合预期但属行为变化）；同 pid 两个活跃 runtime 交替写入时先写者会收到 `INSTANCE_LOCK_LOST`；每次 append 增加一次 owner.json 读取（节流 heartbeat）与一次 `stat`；`runtime.log.replaceAll` 也要求持有锁。
- 迁移：调用方无需改动即可受益；把 `FENCED` 作为错误码判断的旧代码应改为 `FENCING_REJECTED`（仓库内仅 `tests/mission.test.js` 有引用，已更新）。只读消费者建议显式 `readOnly:true` 以防误写。
- 测试：新增 `tests/fencing-enforcement.test.js`（6 项：当前 epoch 接受且事件带 epoch、错/缺 epoch 拒绝且日志零污染、过期 worker 无法 complete/fail/heartbeat/bind/evaluate、recover 后新 epoch 继续完成且旧 worker 始终 fenced、直接 `log.append` 受守卫、旧日志重放与只读视图）与 `tests/runtime-instance-lock.test.js`（9 项：首次写惰性加锁与 close 释放、只读构造不占锁、外来持锁 `INSTANCE_LOCKED` 零污染、只读投影/`readOnly` 不被阻塞、同 pid 接管旧 handle `INSTANCE_LOCK_LOST`、运行中丢锁 fail-closed、`lock:false` 退出、`dataDir` 无日志回退、`JSONL_CONCURRENT_WRITE` 与守卫）。`instance-lock.test.js` 既有 2 项、`mission.test.js` 6 项及 runtime/supervisor/driver/effects/store 相关测试均保持通过；另以两个真实独立 node 进程实测跨进程互斥：A 持锁写入期间 B 写入得 `INSTANCE_LOCKED`，A `close()` 后 B 写入成功且 seq 连续（1、2）。

## 主线集成注记（2026-12-25）

- `src/index.js` 已把 `dataDir` 传入 `toolDefinitions` 并接线审核/提案相关能力；插件 dispose 只释放 dataDir 级 `instance.lock`，`MissionRuntime.close()` 仍需调用方显式调用（或在进程退出钩子/同 pid 接管/`lockStaleMs` 过期后回收），此边界保持不变。
- 全量验证（主线）：`node scripts/check.mjs` → 181 modules；`node --test` → 271/271 通过（含本 ADR 新增的 15 项 fencing/锁测试）。
