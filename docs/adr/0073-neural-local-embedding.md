# ADR-0073：M4 默认本地神经嵌入模型（multilingual-e5-small INT8 ONNX）

> [English](0073-neural-local-embedding.en.md) | 中文

- 状态：Accepted；日期：2026-12-21；里程碑：M4 `0.4.0-alpha.0`

## 选型与许可

- `intfloat/multilingual-e5-small`（MIT）经 `Xenova/multilingual-e5-small` ONNX 导出：
  - 384 维，约 118M 参数，`onnx/model_quantized.onnx` 118,308,185 bytes；
  - 中英优先/多语言，离线 CPU；
  - 运行时：`onnxruntime-node@1.31.1` + `@huggingface/tokenizers@0.2.0`（package.json dependencies；CI `npm ci`）；
  - e5 约定：query 加 `query: ` 前缀，passage 加 `passage: ` 前缀；attention mask mean pooling + L2 normalize。
- 资产由 `scripts/provision-embedding-model.mjs` 固定 SHA-256 下载/校验到 `$DSH_HOME/cairnline/runtime/embedding-model/e5-small`（不提交 git）：
  - model_quantized.onnx `f80102d3f2a1229f387d3c81909990d8945513e347b0eab049f7de3c6f98c193`
  - tokenizer.json `0b44a9d7b51c3c62626640cda0e2c2f70fdacdc25bbbd68038369d14ebdf4c39`
  - tokenizer_config.json `a1d6bc8734a6f635dc158508bef000f8e2e5a759c7d92f984b2c86e5ff53425b`
  - config.json `cb99455288675345e1a4f411438d5d0adbba5fbd3a67ea4fb03c015433b996c1`

## 实现 `src/memory/neural-embedding.js`

- `NeuralLocalEmbedding({runtimeDir?,dimensions=384,maxLength=512,tokenizerFactory?,sessionFactory?,ort?})`：
  - `status()` 检查 model/tokenizer/config 文件；缺失返回 `EMBEDDING_MODEL_UNAVAILABLE` blocked，不静默降级；
  - `init()` 懒加载 tokenizer + `onnxruntime-node` InferenceSession；错误 `EMBEDDING_MODEL_LOAD_FAILED`；
  - `embedBatch(texts, prefix)`：加 e5 前缀、截断 maxLength、pad 到 batch 最大长度、int64 input_ids/attention_mask/token_type_ids；
  - `meanPoolNormalize`：mask 内平均 + L2 归一化（384 维）；
  - `embedQuery` / `embedPassage` 分别用 query/passage 前缀；`embed` 默认 passage。
- `MemoryService._vector(text, kind)`：query 调用 `embedQuery`，文档/去重/consolidate 调用 `embedPassage`（无该方法的 Legacy embedder 回退 `embed`）。
- 插件 config：`memory.embedding = {provider:'neural-local', runtimeDir:'', dimensions:384}`；apply 默认创建 NeuralLocalEmbedding；provider 可显式 `'hash'`（LocalHashEmbedding fallback）或 `'external'`（ExternalEmbeddingAdapter）。
- 导出 `NeuralLocalEmbedding`、`EMBEDDING_MODEL_UNAVAILABLE_CODE`。

## 证据

- `tests/neural-embedding.test.js` **3/3**：缺模型 blocked；meanPoolNormalize mask/单位范数；fake tokenizer/session 验证 query:/passage: 前缀、batch pad、token_type_ids、MemoryService 调用 embedQuery/embedPassage。
- 真实 CPU smoke `scripts/m4-neural-embedding-smoke.mjs`：**PASS 6/6**（neuralRuntimeAvailable、dimensions384、unitNormVector、relevantAboveUnrelated、chineseQuerySemanticRecall、registryName）；中文查询「QEMU 容器隔离怎么实现」与相关英文 passage 余弦 0.8516，与无关 banana bread 0.7352；MemoryService 中文查询 top 为相关 QEMU 记录。报告 `evals/reports/m4-neural-embedding.{json,md}`。
- 安装到 `$DSH_HOME/cairnline/runtime/embedding-model/e5-small`；插件重载后加载验证通过。
