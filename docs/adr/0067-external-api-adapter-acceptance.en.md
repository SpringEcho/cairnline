> [中文](0067-external-api-adapter-acceptance.md) | English

# ADR-0067: External API Adapter Path Acceptance (Real HTTP Loopback, Not Fetch Mock) + Honest Boundaries

- Status: Accepted (adapter path); real third-party provider calls not verified (no keys in environment); Date: 2026-12-20; Milestone: M3 `0.3.0-beta`

## Implementation/Acceptance `scripts/m3-external-api-smoke.mjs`

- Starts a real TCP HTTP OpenAI-compatible loopback server (not an injected fetch mock):
  - `POST /v1/chat/completions`, requires Bearer auth, returns `choices[0].message.content='external loopback reply'` and usage `{prompt_tokens:12,completion_tokens:4,total_tokens:16}`;
- `ModelRouter` external route `{enabled:true, baseUrl, model:'external-test-model', probe:()=>true}`, local=null, fallback=none, defaultRoute=external → `select({route:'external',refresh:true})`;
- `HttpModelAdapter({baseUrl,model,apiKey:'loopback-test-token',timeoutMs:5000}).chat(...)` makes a real HTTP call, verifying request/auth header/response content/usage parsing.

## Measured Results

`evals/reports/m3-external-api.{json,md}`: **PASS 5/5 checks**: externalRouteSelected, realHttpLoopbackCall, bearerAuthSent, contentParsed, usageParsed.

## Honest Boundaries

- In the environment, `DEEPSEEK_API_KEY` / `OPENAI_API_KEY` / `ALIYUN_BAILIAN_API_KEY` are all absent; **no real third-party provider was called**, and we do not claim that real external API integration is complete;
- The adapter/router/auth/response-parsing path has been verified via real TCP HTTP loopback; real DeepSeek chat + Bailian embedding see ADR-0074.
- Real local small-model inference is covered by ADR-0061 (offline TinyStories-260K, not an instruction-following assistant).
