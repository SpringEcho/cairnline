# ADR-0028：ArtifactStore 引用钉住与 pin-aware GC

> [English](0028-artifact-pinning.en.md) | 中文

- 状态：Accepted
- 日期：2026-12-20
- 里程碑：M2 主体第十三片（补齐 ADR-0018/0020 的引用保护）

## 背景

ADR-0018 的 ArtifactStore 与 ADR-0020 的 GC 只支持显式删除/按年龄和字节配额清理，调用方若忘记在清理前排除仍被活跃 mission 引用的工件，会误删证据或 checkpoint。本 ADR 在 ArtifactStore 内增加持久化 pin：被 pin 且未过期的工件不会被 GC 或普通 delete 删除。

## 实现（`src/mission/artifacts.js`）

- 持久化：`<dir>/pins.json`（`{version:1,pins:{<hex>:{ref,hex,owner,reason,pinnedAt,expiresAt}}}`，原子写）；`ArtifactStore` 重载后自动读取；缺失/损坏文件按无 pin 处理。
- `pin(ref, {owner='',reason='',expiresAt=null,at=clock}={})`：仅接受存在且格式有效的工件；写入/覆盖 pin 并返回元数据；无效或工件不存在返回 `null`。
- `unpin(ref)`：删除 pin 条目（无论是否过期），返回是否存在过。
- `isPinned(ref,{now=clock}={})`：有 pin 且 `expiresAt` 为空/`expiresAt > now` 才为 true。
- `pins({now=clock,includeExpired=false}={})`：列出活跃 pin（或包含过期）。
- `delete(ref,{force=false}={})`：活跃 pin 保护下返回 `false` 且不删除；`force:true` 强制删除并清理对应 pin 条目；过期 pin 不阻止删除。删除成功且存在 pin 时自动移除该 pin。
- `gc({maxAgeMs?,maxBytes?,now?,dryRun?})`：
  1. 先清理过期 pin 条目（`expiresAt <= now`）；
  2. 活跃 pin 且工件存在的引用进入 `skippedPinned`，从年龄清理和配额清理候选中排除；
  3. **字节配额统计包含 pinned 工件的字节**：只淘汰未 pinned 的最旧工件，直到 `pinnedBytes + unpinnedRemaining <= maxBytes` 或只剩 pinned；若 pinned 字节本身已超配额，不再删除任何 pinned 工件（返回 `remainingBytes` 仍为总保留字节）；
  4. 实际删除候选工件（内部 `force:true`，因为已由本次 gc 判定非活跃 pin）；`dryRun` 不删除但正确计算 include-pinned 的 `remainingBytes/remainingCount`；
  5. 返回值新增 `skippedPinned`/`skippedPinnedCount`。

## 证据

- `tests/artifact-pins.test.js`（4/4）：
  1. pin/unpin 元数据与持久化、过期判定、非法/不存在工件拒绝；
  2. 年龄 GC 只删未 pinned，unpin 后可收集；
  3. 配额 GC 计入 pinned 字节，按最旧未 pinned 淘汰，dry-run 不删；pinned 超过配额也不删除；
  4. 活跃 pin 拒绝普通 delete；过期后 GC 删除并清理失效 pin；force delete 清除 pin。
- `evals/suites/m2-artifact-pins.mjs` → `evals/reports/m2-artifact-pins.{json,md}`（4/4）。
- 全仓库测试 **97/97**（原 93 + 本 ADR 4）；其它 eval 套件保持通过。

## 明确未实现 / 后续

- 尚未自动根据 MissionRuntime 的活跃 checkpoint/evidence 引用设置/续期/释放 pin（当前由调用方或未来接线显式 pin/unpin；临时 `expiresAt` 可作租约式保护）；
- 尚未实现插件级自动定时 GC/配额策略、工件引用计数/可达性分析；
- 结构化 compaction 后端、基础看板、真实 DSH 宿主 + 实 provider 强杀恢复端到端验收仍是 M2 收口缺口。
