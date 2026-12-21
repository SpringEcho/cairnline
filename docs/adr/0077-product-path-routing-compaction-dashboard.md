# ADR-0077：TieredModelRouter / 容器状态 / compaction / dashboard 接入产品工具路径

状态：Accepted；日期：2026-12-21；里程碑：M4 `0.4.0-alpha.0`

> [English](0077-product-path-routing-compaction-dashboard.en.md) | 中文

## 变更

- `llm/stream` 产品钩子接入 `selectDshModelTier`：
  - 新增 `config.modelRouting`（默认 enabled、provider `deepseek-official`、defaultTier standard、allowDegradation true、threshold 0.85、strong/standard/cheap 三档）；
  - 仅当请求 provider 匹配配置 provider 时改写 `options.provider/model`，并在预算预留/估算/结算前生效；
  - 使用 `ledger.status(accountId).pressure` 作为预算压力，压力超过阈值时由 strong 降级到 standard（向便宜档降级）；显式禁用降级时抛 `MODEL_DEGRADATION_REQUIRED`。
- 新增工具（均加入 `DEFAULT_CORE_TOOLS`、`CAIRNLINE_OWN_TOOLS`、tool-effect-interceptor 白名单，避免渐进披露误 deny）：
  - `cairnline_compact`：调用 `buildMissionCompaction` 返回确定性结构化 compaction digest（goal/state/completed/pending/facts/evidence/verbatim tail）；
  - `cairnline_dashboard`：返回 `buildDashboardState` 的实时 JSON（missions/tasks/attempts/evaluations/accounts/escalations）；
  - `cairnline_isolation`：返回当前隔离策略与状态（mode/runtimeDir/blocked/blockedReason/worktreeFallbackAllowed/status/bundleOk）。
- 容器默认隔离仍由 `mission.isolation` 默认 `container/qemu` 驱动；相关状态与工厂通过 `ctx.cairnlineIsolation` 和 `cairnline_isolation` 工具暴露，缺失/校验失败显式 blocked。

## 证据

- `tests/product-wiring.test.js` 3/3：
  1. `selectDshModelTier` 选档/预算压力降级/禁止降级 `MODEL_DEGRADATION_REQUIRED`/空配置返回 null；
  2. apply 后 `llm/stream` 实际改写 provider/model；第一轮 strong，第二轮因 ledger pressure >= threshold 降级为 standard；
  3. `cairnline_compact` 返回 `[Structured compaction]` 且包含 mission goal；`cairnline_dashboard` 返回包含 mission 的 JSON；`cairnline_isolation` 返回容器模式/blocked/status 信息。
- `tests/plugin.test.js` + `tests/evaluator-isolation.test.js` 18/18 通过（工具曝光/权限隔离未回归）。

## 备注

- `cairnline_compact` 以工具方式暴露结构化摘要；DSH CompactionEngine 原生替换与 DSH Web client slot 仍属于后续原生 seam 深度集成，当前产品路径可通过工具和本地 dashboard 服务消费。
