# M4 neural local embedding smoke

- generated: 2026-12-21T03:18:11.170Z
- result: **PASS**

| Check | Result |
|---|---|
| neuralRuntimeAvailable | PASS |
| dimensions384 | PASS |
| unitNormVector | PASS |
| relevantAboveUnrelated | PASS |
| chineseQuerySemanticRecall | PASS |
| registryName | PASS |

- model: multilingual-e5-small INT8 ONNX (MIT), 384 dims, runtime=C:\Users\Fancy\.dsh\cairnline\runtime\embedding-model\e5-small
- query: `QEMU 容器隔离怎么实现`; similarity relevant=0.8516, unrelated=0.7352
- memory recall top: `QEMU microVM uses Alpine Linux and TCG acceleration for container isolation` score=0.665

> Real CPU ONNX inference with bundled pinned e5-small INT8 model; model assets are provisioned outside git via scripts/provision-embedding-model.mjs.
