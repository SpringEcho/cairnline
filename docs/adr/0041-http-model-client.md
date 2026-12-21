# ADR-0041：HTTP 模型客户端（本地/外部 OpenAI 兼容路由，M3 第十片）

> [English](0041-http-model-client.en.md) | 中文

- 状态：Accepted；日期：2026-12-20；里程碑：M3 `0.3.0-alpha.0` 进行中

## 实现（`src/mission/model-client.js`，自 `src/index.js` 导出）

- `HttpModelAdapter({baseUrl, model, apiKey?, timeoutMs=15000, endpoint='/chat/completions', headers?, fetchImpl?})`；缺少 baseUrl/model 抛 TypeError；默认使用 global fetch，可注入 fetchImpl。
- `chat(messages, {maxTokens?, temperature?, headers?, endpoint?, signal?})`：
  - POST `${baseUrl}${endpoint}`，JSON `{model, messages, max_tokens?, temperature?}`；若配置 apiKey 添加 `Authorization: Bearer <key>`（不日志/不持久化）；
  - 2xx JSON 解析 `choices[0].message.content` 或 `output_text`/`response`，返回 `{content, usage, model, raw}`；
  - 非 2xx → `MODEL_HTTP_ERROR`（status、响应片段）；非 JSON/缺 content → `MODEL_INVALID_RESPONSE`；
  - 超时或外部 signal abort → AbortController 取消请求，抛 `MODEL_TIMEOUT`（classification transient）；超时后清理 timer。
- 可作为本地模型（Ollama/vLLM/LM Studio 等 OpenAI 兼容端点）或外部 API 的调用层；与 ModelRouter 配合使用。

## 证据

- `tests/model-client.test.js` 4/4：成功请求验证 path/auth/body/params 与 content/usage/model 解析；502→MODEL_HTTP_ERROR(status=502) 与缺 content→MODEL_INVALID_RESPONSE；1000ms 慢服务在 60ms 超时被 abort 为 transient MODEL_TIMEOUT；构造校验与注入 fetchImpl/output_text。
- `evals/suites/m3-model-client.mjs` → `evals/reports/m3-model-client.{json,md}` 4/4；全仓库测试 142/142。

## 未实现

- 本地小模型实际随包嵌入/运行时/进程管理（当前只通过 HTTP 端点调用）；流式响应/工具调用/多模态/重试退避/成本与预算记账/HTTP 健康检查/凭据存储；自包含容器后端/实际容器执行/adapter、冲突任务/HITL、插件自动 supervisor timer/多实例锁、任务板跨进程锁、完整并行修复端到端验收。
