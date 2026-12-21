# ADR-0040：本地/外部模型路由基础（M3 第九片）

> [English](0040-model-router.en.md) | 中文

- 状态：Accepted；日期：2026-12-20；里程碑：M3 `0.3.0-alpha.0` 进行中

## 实现（`src/mission/model-router.js`）

- `ModelRouter({local?, external?, fallback='external', defaultRoute='auto', probe?})`：local/external 各有 `{enabled?, model?, baseUrl?, probe?}`。
- `status({refresh?})` 缓存探测状态：configured/enabled/available/model/baseUrl；默认 probe：显式 `probe()` 优先；`baseUrl+command` 时执行 `--version`；有 baseUrl 的端点视为已配置可达（真实 HTTP 健康检查由 adapter 做）；disabled/缺配置为不可用。
- `select({route='auto'|'local'|'external', refresh?})`：auto 优先 local 然后 external；显式 route 主选后按 `fallback`（local/external/none）尝试；返回 `{ok:true, route, model, baseUrl, fallbackUsed, tried}`；全部不可用抛结构化 `MODEL_UNAVAILABLE`（blocked=true、tried、status），绝不假装路由可用。
- 证据：`tests/model-router.test.js` 3/3；`evals/suites/m3-model-router.mjs` 3/3 → `evals/reports/m3-model-router.{json,md}`；全仓库测试 138/138。

## 未实现

- 本地小模型实际嵌入/运行时与推理调用、外部 API 真实请求/超时/重试/成本记账、HTTP 健康检查/凭据管理；
- 自包含容器运行时/实际容器执行/容器 adapter、冲突任务/HITL、插件自动 supervisor timer/多实例锁、任务板跨进程锁、完整并行修复端到端验收。
