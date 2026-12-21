# ADR-0054：M3 P0 安全与一致性止血批次

> [English](0054-security-consistency-hardening.en.md) | 中文

- 状态：Accepted；日期：2026-12-20；里程碑：M3 `0.3.0-alpha.0`

本批针对风险复盘中的 P0 项做窄范围修复，不扩新功能：

## 1. CLI worker 环境变量白名单（`src/mission/cli-adapter.js`）

- 默认不再继承完整 `process.env`；只继承白名单（PATH/SystemRoot/WINDIR/COMSPEC/TEMP/TMP/TMPDIR/USERPROFILE/HOME/HOMEDRIVE/HOMEPATH/OS，大小写不敏感）。
- `inheritEnv:true` 显式开启时也过滤含 KEY/TOKEN/SECRET/PASSWORD/PASSWD/CREDENTIAL/AUTH 的宿主变量；调用方显式 `env` 条目保留（caller-owned）。
- `CAIRNLINE_INPUT`、`CAIRNLINE_WORKER_ID` 保持不变。
- 证据：`tests/cli-adapter-env.test.js` 1/1（宿主 DEEPSEEK_API_KEY/MY_CUSTOM_TOKEN 不出现在子进程；PATH 存在；显式 APP_MODE/APP_TOKEN 正常传入）。

## 2. Dashboard 写端点鉴权 + CSRF/Origin + 锁内 resolve

- `createDashboardServer({token?})` 默认生成随机 token 并在返回 handle 上暴露 `token`；HTML 的 HITL form 内嵌 hidden token；`POST /api/escalations/:itemId/resolve` 必须携带正确 `token`（body 或 `x-cairnline-token`），否则 403；缺失/无效 token 不改变 escalation。
- 默认校验 `Origin`（host 必须匹配请求 Host）与 `Sec-Fetch-Site`（只允许 same-origin/none），跨站请求 403；`allowUnauthenticatedWrites:true` 仅为显式逃生阀；`checkOrigin:false` 可显式关闭（默认开启）。
- `MergeQueue.resolveEscalation` 现在走 queueFile 同步锁 + 锁内 reload/save（`_resolveEscalationUnlocked` 供已持锁的 processNext resolver 路径内部复用）；锁被占用超时抛 `QUEUE_LOCKED`，dashboard 映射为 409。
- 证据：`tests/dashboard-hitl.test.js` 2/2（无 token 403、Origin evil 403 且 escalation 仍 open、带 token 303 并 resolved）；`tests/merge-escalation.test.js` 4/4（持锁时 resolveEscalation 抛 QUEUE_LOCKED 且仍 open，释放后成功）。

## 3. ContainerWorkerAdapter 参数加固（`src/mission/container-worker.js`）

- 镜像默认必须由 `@sha256:<64hex>` 锁定（否则 `IMAGE_NOT_PINNED`）；仅 `allowTaggedImage:true` 显式允许 tag。
- 默认非 root 用户 `65534:65534`（`user:'0'/'0:0'/'root...'` 抛 TypeError）；强制 `--cap-drop ALL` 与 `--user` 加在 hardened args。
- `extraArgs` 仅允许 `--env`、`--label`、`--ulimit`、`--tmpfs`（flag+value 成对、拒绝 NUL/换行；tmpfs 必须绝对路径），拒绝 `--privileged`、`--network host` 等任意覆盖 flags（`CONTAINER_ARG_REJECTED`）。
- mount target 必须为绝对规范路径且不含 `..`；仍保留 `--network none`、`--read-only`、`--security-opt no-new-privileges`、内存/CPU/pids 限制。
- 证据：`tests/container-worker.test.js` 4/4（新增 digest/tag 拒绝、extraArgs 拒绝、root user 拒绝、cap-drop/user 断言）。

## 4. 冲突 mission 状态不再伪装完成（`MergeQueue`）

- 解决 resolver 或人工 `resolveEscalation` 只把 `conflictMissions[itemId].escalationResolved=true`、`resolvedAt` 写入并保留 `completionAuthority:'mission-runtime'`；**不再把 `state` 从 draft/running 改成 `resolved`**；MissionRuntime 任务状态仍是唯一完成权威。
- 证据：`tests/conflict-task-dispatch.test.js` 4/4（resolver 后 state 仍 draft、escalationResolved=true、completionAuthority=mission-runtime，重开后保持）。

## 5. 热重载不自动 orphan（`src/index.js` / `src/config.js`）

- `mission.autoRecoverOnHotReload` 默认 false；进程内按 `dataDir` 记录已 boot 目录（globalThis set），首次 apply 才运行 startup recoverOrphans；同一进程后续热重载默认跳过，避免把 live active/expired attempt 直接 orphan。
- 显式 `autoRecoverOnHotReload:true` 可在热重载时恢复；`autoRecoverOnStart:false` 保持禁用。
- 证据：`tests/startup-recovery.test.js` 3/3（同进程二次热重载不 orphan；显式 opt-in 后 orphan）。

## 证据汇总

- 定向测试：`tests/cli-adapter-env.test.js`、`container-worker.test.js`、`dashboard-hitl.test.js`、`conflict-task-dispatch.test.js`、`merge-escalation.test.js`、`startup-recovery.test.js` 合计 18/18 通过；全仓库目标 166 测试由 CI 复核。

## 仍存在的风险（未在本批解决）

- **自包含容器后端**（M3 必选）仍缺：当前验证环境无 docker/podman/WSL distro，container worker 仍只有 fake-spawn 单测；真实容器执行/干净机器验收未完成。
- 通用任务板/账本跨进程锁与正式租约协议未做；Supervisor 锁仍为 mtime 心跳。
- 本地小模型随包嵌入、真实 conflict mission 驱动/HITL 通知、容器版并行修复端到端未做。
- Dashboard 仍为独立本地服务（非 DSH Web slot）；无用户账户体系（token/Origin 为本地防护，不替代正式认证）。
- `ContainerWorkerAdapter` 未强制 seccomp 自定义 profile/只读镜像签名校验；镜像 digest 只保证内容寻址，不保证来源可信。
