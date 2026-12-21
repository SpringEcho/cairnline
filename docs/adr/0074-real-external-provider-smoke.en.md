> [中文](0074-real-external-provider-smoke.md) | English

# ADR-0074: Real external provider smoke (DeepSeek chat + Alibaba Cloud Bailian embedding)

- Status: Accepted (real call PASS); Date: 2026-12-21; Milestone: M4 `0.4.0-alpha.0`

## Implement `scripts/m4-external-provider-smoke.mjs`

- Credentials are read only from environment variables: `DEEPSEEK_API_KEY`, `ALIYUN_BAILIAN_API_KEY` (or `DASHSCOPE_API_KEY`); the script does not print or persist them, the report contains no keys; error text is redacted for `sk-...`.
- DeepSeek chat: `DEEPSEEK_BASE_URL` defaults to `https://api.deepseek.com`, `DEEPSEEK_MODEL` defaults to `deepseek-chat`; `HttpModelAdapter` makes a real POST to `/chat/completions`, Bearer auth, prompt "Reply with exactly one word: pong", max_tokens 16, temperature 0.
- Alibaba Cloud Bailian embedding: `BAILIAN_BASE_URL` defaults to `https://ws-64w0isu7lay8pryw.cn-beijing.maas.aliyuncs.com/compatible-mode/v1`, `BAILIAN_EMBEDDING_MODEL` defaults to `text-embedding-v3`; `ExternalEmbeddingAdapter` makes a real POST to `/embeddings`.
- Results are written to `evals/reports/m4-external-provider.{json,md}` (containing only provider/model/usage/vector dimensions and preview, no keys).

## Measured results (2026-12-21)

**PASS 2/2**

| Call | Result |
|---|---|
| DeepSeek chat | Success, reply `pong`, response model `deepseek-flash`, usage `{prompt_tokens:12, completion_tokens:2, total_tokens:14}`, 755ms |
| Bailian embedding | Success, model `text-embedding-v3`, returned a 1024-dimensional vector, 283ms |

## Boundaries

- Real-call credentials are read only from process environment variables; keys are not written to reports or the repository.
- 
- External embedding does not depend on DeepSeek (the DeepSeek API has no embeddings endpoint); the default local embedding is provided by ADR-0073.
