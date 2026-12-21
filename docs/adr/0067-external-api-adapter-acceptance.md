# ADR-0067：外部 API 适配路径验收（真实 HTTP loopback，非 fetch mock）+ 诚实边界

> [English](0067-external-api-adapter-acceptance.en.md) | 中文

- 状态：Accepted（adapter 路径）；真实第三方 provider 调用未验证（环境无 key）；日期：2026-12-20；里程碑：M3 `0.3.0-beta`

## 实现/验收 `scripts/m3-external-api-smoke.mjs`

- 启动真实 TCP HTTP OpenAI-compatible loopback server（非注入 fetch mock）：
  - `POST /v1/chat/completions`，要求 Bearer auth，返回 `choices[0].message.content='external loopback reply'` 与 usage `{prompt_tokens:12,completion_tokens:4,total_tokens:16}`；
- `ModelRouter` external route `{enabled:true, baseUrl, model:'external-test-model', probe:()=>true}`、local=null、fallback=none、defaultRoute=external → `select({route:'external',refresh:true})`；
- `HttpModelAdapter({baseUrl,model,apiKey:'loopback-test-token',timeoutMs:5000}).chat(...)` 真实 HTTP 调用，验证请求/鉴权头/响应内容/usage 解析。

## 实测结果

`evals/reports/m3-external-api.{json,md}`：**PASS 5/5 checks**：externalRouteSelected、realHttpLoopbackCall、bearerAuthSent、contentParsed、usageParsed。

## 诚实边界

- 环境中 `DEEPSEEK_API_KEY` / `OPENAI_API_KEY` / `ALIYUN_BAILIAN_API_KEY` 均不存在，**没有调用真实第三方 provider**，不声称真实外部 API 已完成；
- adapter/router/鉴权/响应解析路径已通过真实 TCP HTTP loopback 验证；真实 DeepSeek chat + 百炼 embedding 见 ADR-0074。
- 本地小模型真实推理由 ADR-0061 覆盖（离线 TinyStories-260K，非指令跟随助手）。
