# ADR-0068：M4 Memory Service seam + 本地混合召回 + 敏感拒绝/审计

> [English](0068-memory-service-local.en.md) | 中文

- 状态：Accepted；日期：2026-12-20；里程碑：M4 `0.4.0-alpha.0`

## 实现

### `src/memory/embeddings.js`

- `LocalHashEmbedding({dimensions=256})`：离线确定性多语言 char/word n-gram 哈希向量（中英+混合），L2 归一化；`embed`/`embedBatch`、`tokenize`、`cosineSimilarity`。
- `ExternalEmbeddingAdapter({baseUrl,model,apiKey?,timeoutMs?,endpoint='/embeddings',fetchImpl?})`：OpenAI-compatible `/embeddings` HTTP 客户端，Bearer 鉴权，AbortController 超时，`EMBEDDING_HTTP_ERROR`/`EMBEDDING_INVALID_RESPONSE`/`EMBEDDING_TIMEOUT`；key 不落日志/不持久化。
- `createEmbeddingService({provider:'local'|'external',local?,external?})`。

### `src/memory/memory-service.js`

- 统一 seam：`remember / recall / forget / consolidate / review / export / status`；持久化 `<dataDir>/memory/records.json`（原子 tmp+rename），审计 `<dataDir>/memory/audit.jsonl`。
- 记录模型：id/scope(mission|project|global)/kind(episodic|semantic|procedural|preference)/content/summary/refs/source/confidence/importance/topic/timestamps/expiresAt/hash/status/conflictsWith。
- `remember`：
  - 凭据/密钥扫描（sk-、ghp_/github_pat_、AKIA、AIza、xox*、PRIVATE KEY、password/token/api_key 赋值、Bearer 长 token）命中抛 `MEMORY_SENSITIVE_REJECTED`，审计仅记 reject-sensitive 不含内容；
  - 精确 hash 去重 + 近邻余弦 ≥0.95 去重（同 scope/kind，topic 不同不合并）；
  - 同 scope+topic 不同内容并存并互写 `conflictsWith`；
  - global scope 默认 `pending_review`，`review(id,{approved})` 后才可 recall（mission/project 默认 approved）；
  - `expiresAt` TTL。
- `recall(query,{scope/scopes,kinds,maxItems,maxChars,includeGlobal,now})`：混合评分 = 0.55 vector + 0.20 lexical + 0.15 importance + 0.10 recency（无 query 时 importance+recency）；scope 过滤（非 global scope 默认含 global）、kinds、预算截断，返回 record + score + components + refs/source；更新 lastUsedAt 持久化。
- `forget({id|scope|source,reason})`：删除并逐条写审计（仅 id/scope/source/reason，不含内容）。
- `consolidate({scope,nearThreshold})`：移除过期、合并精确/近邻重复（保留高 importance+confidence，合并 refs，审计 merge/forget 不含内容）。
- `export({scope,includePending})`。

### 插件接入

- `src/config.js`：`memory:{enabled:true,provider:'local',nearDuplicateThreshold:0.95}`。
- `src/index.js` apply：创建 `ctx.cairnlineMemory = new MemoryService({file:<dataDir>/memory/records.json,auditFile:<dataDir>/memory/audit.jsonl})`。
- 导出 MemoryService、LocalHashEmbedding、ExternalEmbeddingAdapter、createEmbeddingService、cosineSimilarity、tokenize、MEMORY_SENSITIVE_CODE、containsSensitive。

## 证据

- `tests/memory-service.test.js` **4/4**：remember/recall 中英混合+scope+refs/source+持久化重开；敏感拒绝且审计无 secret；精确/近邻去重、topic 冲突并存、global review gate；TTL/forget 审计无内容/consolidate 去重过期合并/本地向量/ExternalEmbeddingAdapter HTTP 请求格式。
- M4 仍未完成：默认本地**神经嵌入模型**（当前默认是离线 hash n-gram 向量，属等价本地向量方案但非量化神经模型）；SQLite FTS5/sqlite-vec 混合存储；memcore 桥；评测回归门禁；模型分层路由与降级；政策文档/外部贡献者等。
