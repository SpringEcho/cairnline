# M4 real external provider smoke

- generated: 2026-12-21T03:18:42.507Z
- result: **PASS**

| Check | Result |
|---|---|
| deepseekChatSucceeded | PASS |
| bailianEmbeddingSucceeded | PASS |

- DeepSeek: {"ok":true,"baseUrl":"https://api.deepseek.com","model":"deepseek-flash","contentPreview":"pong","usage":{"prompt_tokens":12,"completion_tokens":2,"total_tokens":14,"prompt_tokens_details":{"cached_tokens":0},"prompt_cache_hit_tokens":0,"prompt_cache_miss_tokens":12},"elapsedMs":755}
- Bailian embedding: {"ok":true,"baseUrl":"https://ws-64w0isu7lay8pryw.cn-beijing.maas.aliyuncs.com/compatible-mode/v1","model":"text-embedding-v3","dimensions":1024,"first3":[-0.0184,0.0275,-0.0822],"elapsedMs":283}

> Credentials are read from environment only; no secrets are stored in this report.
