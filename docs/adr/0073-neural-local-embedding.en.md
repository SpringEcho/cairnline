> [中文](0073-neural-local-embedding.md) | English

# ADR-0073: M4 Default Local Neural Embedding Model (multilingual-e5-small INT8 ONNX)

- Status: Accepted; Date: 2026-12-21; Milestone: M4 `0.4.0-alpha.0`

## Selection and Licensing

- `intfloat/multilingual-e5-small` (MIT) via `Xenova/multilingual-e5-small` ONNX export:
  - 384 dimensions, ~118M parameters, `onnx/model_quantized.onnx` 118,308,185 bytes;
  - Chinese/English priority / multilingual, offline CPU;
  - Runtime: `onnxruntime-node@1.31.1` + `@huggingface/tokenizers@0.2.0` (package.json dependencies; CI `npm ci`);
  - e5 convention: query prefixed with `query: `, passage prefixed with `passage: `; attention mask mean pooling + L2 normalize.
- Assets are downloaded/verified by `scripts/provision-embedding-model.mjs` with pinned SHA-256 to `$DSH_HOME/cairnline/runtime/embedding-model/e5-small` (not committed to git):
  - model_quantized.onnx `f80102d3f2a1229f387d3c81909990d8945513e347b0eab049f7de3c6f98c193`
  - tokenizer.json `0b44a9d7b51c3c62626640cda0e2c2f70fdacdc25bbbd68038369d14ebdf4c39`
  - tokenizer_config.json `a1d6bc8734a6f635dc158508bef000f8e2e5a759c7d92f984b2c86e5ff53425b`
  - config.json `cb99455288675345e1a4f411438d5d0adbba5fbd3a67ea4fb03c015433b996c1`

## Implementation `src/memory/neural-embedding.js`

- `NeuralLocalEmbedding({runtimeDir?,dimensions=384,maxLength=512,tokenizerFactory?,sessionFactory?,ort?})`:
  - `status()` checks model/tokenizer/config files; if missing, returns `EMBEDDING_MODEL_UNAVAILABLE` blocked, no silent fallback;
  - `init()` lazily loads tokenizer + `onnxruntime-node` InferenceSession; error `EMBEDDING_MODEL_LOAD_FAILED`;
  - `embedBatch(texts, prefix)`: adds e5 prefix, truncates to maxLength, pads to batch max length, int64 input_ids/attention_mask/token_type_ids;
  - `meanPoolNormalize`: averages within mask + L2 normalization (384 dimensions);
  - `embedQuery` / `embedPassage` use query/passage prefixes respectively; `embed` defaults to passage.
- `MemoryService._vector(text, kind)`: query calls `embedQuery`, document/dedup/consolidate calls `embedPassage` (Legacy embedder without this method falls back to `embed`).
- Plugin config: `memory.embedding = {provider:'neural-local', runtimeDir:'', dimensions:384}`; apply creates NeuralLocalEmbedding by default; provider can explicitly be `'hash'` (LocalHashEmbedding fallback) or `'external'` (ExternalEmbeddingAdapter).
- Exports `NeuralLocalEmbedding`, `EMBEDDING_MODEL_UNAVAILABLE_CODE`.

## Evidence

- `tests/neural-embedding.test.js` **3/3**: missing model blocked; meanPoolNormalize mask/unit norm; fake tokenizer/session verifies query:/passage: prefixes, batch pad, token_type_ids, MemoryService calling embedQuery/embedPassage.
- Real CPU smoke `scripts/m4-neural-embedding-smoke.mjs`: **PASS 6/6** (neuralRuntimeAvailable, dimensions384, unitNormVector, relevantAboveUnrelated, chineseQuerySemanticRecall, registryName); Chinese query "QEMU 容器隔离怎么实现" vs relevant English passage cosine 0.8516, vs unrelated banana bread 0.7352; MemoryService Chinese query top is the relevant QEMU record. Report `evals/reports/m4-neural-embedding.{json,md}`.
- Installed to `$DSH_HOME/cairnline/runtime/embedding-model/e5-small`; verified loading after plugin reload.
