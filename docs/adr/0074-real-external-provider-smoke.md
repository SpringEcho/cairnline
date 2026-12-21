# ADR-0074：真实外部 provider smoke（DeepSeek chat + 阿里云百炼 embedding）

- 状态：Accepted（真实调用 PASS）；日期：2026-12-21；里程碑：M4 `0.4.0-alpha.0`

## 实现 `scripts/m4-external-provider-smoke.mjs`

- 凭据只读环境变量：`DEEPSEEK_API_KEY`、`ALIYUN_BAILIAN_API_KEY`（或 `DASHSCOPE_API_KEY`）；脚本不打印、不持久化、报告不含 key；错误文本脱敏 `sk-...`。
- DeepSeek chat：`DEEPSEEK_BASE_URL` 默认 `https://api.deepseek.com`，`DEEPSEEK_MODEL` 默认 `deepseek-chat`；`HttpModelAdapter` 真实 POST `/chat/completions`，Bearer auth，prompt「Reply with exactly one word: pong」，max_tokens 16、temperature 0。
- 阿里云百炼 embedding：`BAILIAN_BASE_URL` 默认 `https://ws-64w0isu7lay8pryw.cn-beijing.maas.aliyuncs.com/compatible-mode/v1`，`BAILIAN_EMBEDDING_MODEL` 默认 `text-embedding-v3`；`ExternalEmbeddingAdapter` 真实 POST `/embeddings`。
- 结果写 `evals/reports/m4-external-provider.{json,md}`（只含 provider/model/usage/向量维度与预览，无密钥）。

## 实测结果（2026-12-21）

**PASS 2/2**

| 调用 | 结果 |
|---|---|
| DeepSeek chat | 成功，回复 `pong`，响应 model `deepseek-flash`，usage `{prompt_tokens:12, completion_tokens:2, total_tokens:14}`，755ms |
| 百炼 embedding | 成功，model `text-embedding-v3`，返回 1024 维向量，283ms |

## 边界

- 真实调用使用用户临时提供的 key，环境变量只在本机进程内使用；报告/仓库未写入 key（已 rg 扫描确认）。
- 用户表示会销毁这些 key；销毁后真实 smoke 需重新设置环境变量。
- 外部 embedding 不依赖 DeepSeek（DeepSeek API 无 embeddings endpoint）；默认本地 embedding 由 ADR-0073 提供。
