> [中文](0068-memory-service-local.md) | English

# ADR-0068: M4 Memory Service seam + local hybrid recall + sensitive rejection/audit

- Status: Accepted; Date: 2026-12-20; Milestone: M4 `0.4.0-alpha.0`

## Implementation

### `src/memory/embeddings.js`

- `LocalHashEmbedding({dimensions=256})`: offline deterministic multilingual char/word n-gram hash vectors (Chinese-English + mixed), L2-normalized; `embed`/`embedBatch`, `tokenize`, `cosineSimilarity`.
- `ExternalEmbeddingAdapter({baseUrl,model,apiKey?,timeoutMs?,endpoint='/embeddings',fetchImpl?})`: OpenAI-compatible `/embeddings` HTTP client, Bearer auth, AbortController timeout, `EMBEDDING_HTTP_ERROR`/`EMBEDDING_INVALID_RESPONSE`/`EMBEDDING_TIMEOUT`; key is not logged/not persisted.
- `createEmbeddingService({provider:'local'|'external',local?,external?})`.

### `src/memory/memory-service.js`

- Unified seam: `remember / recall / forget / consolidate / review / export / status`; persists `<dataDir>/memory/records.json` (atomic tmp+rename), audit `<dataDir>/memory/audit.jsonl`.
- Record model: id/scope(mission|project|global)/kind(episodic|semantic|procedural|preference)/content/summary/refs/source/confidence/importance/topic/timestamps/expiresAt/hash/status/conflictsWith.
- `remember`:
  - Credential/secret scanning (sk-, ghp_/github_pat_, AKIA, AIza, xox*, PRIVATE KEY, password/token/api_key assignments, Bearer long token) on hit throws `MEMORY_SENSITIVE_REJECTED`, audit only records reject-sensitive without content;
  - Exact hash dedup + near-neighbor cosine ≥0.95 dedup (same scope/kind, different topic not merged);
  - Same scope+topic with different content coexist and write `conflictsWith` to each other;
  - global scope defaults to `pending_review`, only recallable after `review(id,{approved})` (mission/project default approved);
  - `expiresAt` TTL.
- `recall(query,{scope/scopes,kinds,maxItems,maxChars,includeGlobal,now})`: hybrid scoring = 0.55 vector + 0.20 lexical + 0.15 importance + 0.10 recency (importance+recency when no query); scope filtering (non-global scope includes global by default), kinds, budget truncation, returns record + score + components + refs/source; updates lastUsedAt and persists.
- `forget({id|scope|source,reason})`: deletes and writes audit per item (only id/scope/source/reason, no content).
- `consolidate({scope,nearThreshold})`: removes expired, merges exact/near-neighbor duplicates (keeps higher importance+confidence, merges refs, audit merge/forget without content).
- `export({scope,includePending})`.

### Plugin integration

- `src/config.js`: `memory:{enabled:true,provider:'local',nearDuplicateThreshold:0.95}`.
- `src/index.js` apply: creates `ctx.cairnlineMemory = new MemoryService({file:<dataDir>/memory/records.json,auditFile:<dataDir>/memory/audit.jsonl})`.
- Exports MemoryService, LocalHashEmbedding, ExternalEmbeddingAdapter, createEmbeddingService, cosineSimilarity, tokenize, MEMORY_SENSITIVE_CODE, containsSensitive.

## Evidence

- `tests/memory-service.test.js` **4/4**: remember/recall Chinese-English mixed + scope + refs/source + persistence reopen; sensitive rejection with no secret in audit; exact/near-neighbor dedup, topic conflict coexistence, global review gate; TTL/forget audit without content/consolidate dedup expired merge/local vectors/ExternalEmbeddingAdapter HTTP request format.
- M4 still incomplete: default local **neural embedding model** (current default is offline hash n-gram vectors, an equivalent local vector approach but not a quantized neural model); SQLite FTS5/sqlite-vec hybrid storage; memcore bridge; evaluation regression gate; model tiered routing and fallback; policy docs/external contributors, etc.
