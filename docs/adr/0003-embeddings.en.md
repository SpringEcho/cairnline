> [中文](0003-embeddings.md) | English

# ADR-0003: Vector Retrieval — Built-in Local Small Model + External API Adapter

- Status: Accepted
- Date: 2026-12-19
- Milestone: M0 decision; M3 delivery (M1 may transition with FTS first)

## Background

Memory and context retrieval require semantic recall. User requirement: ship a local small embedding model by default, while also supporting external APIs. Must balance offline availability, privacy, installation size, and cross-language (Chinese/English) support.

## Decision

1. **Built-in by default**: Distribute a **small, quantized, offline-capable multilingual (Chinese/English-first) embedding model** and its local inference runtime with the Cairnline installation directory; first use requires no network and no key. The installer verifies model file hashes, and licenses are annotated with the package.
2. **Local hybrid recall**: SQLite FTS5 (BM25) + local vector index (sqlite-vec or equivalent) + recency + importance, fused via RRF/weighted fusion; vector retrieval is part of the default path, not an optional plugin.
3. **External API adapter**: Also provide an OpenAI-compatible embeddings adapter (endpoint, model, dimensions, batch size configurable); deployers can switch `memory.embedding.provider` to external in configuration; keys are managed by the credential proxy and do not enter prompts or logs; when external embeddings are enabled, explicitly state in documentation that "text will be sent to the configured endpoint."
4. **Versioning**: Each vector index record carries the model identifier and dimensions; switching embedding models triggers a background index rebuild, with the old index retained until rebuild completes; retrieval results annotate the model used.
5. **Degradation**: When the local model cannot be loaded (corrupted file, unsupported CPU instruction set), report an explicit error and allow configuration to BM25-only, rather than silently having no vectors.
6. **Specific selection**: In M3, determine the default model based on Chinese/English bilingual recall benchmarks, memory/latency, distribution size, and license review (candidates are the e5-small / bge-small multilingual series or equivalents), with results written into a revision of this ADR or a new ADR.

## Consequences

- Installer package size increases (model + runtime), requiring budgeting and lazy-loading strategy; first load has a one-time startup latency.
- Maintaining a fully offline default benefits privacy; external API is explicit opt-in.
- Need to track licenses and security updates for the embedding model and its runtime.
