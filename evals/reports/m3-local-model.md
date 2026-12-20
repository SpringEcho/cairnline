# M3 local small-model embedding smoke

- generated: 2026-12-20T13:54:25.347Z
- result: **PASS**

| Check | Result |
|---|---|
| localRuntimeAvailable | PASS |
| realInferenceProducedText | PASS |
| deterministicGreedyOutput | PASS |
| modelAndRuntimeReported | PASS |
| noApiKeyRequired | PASS |

- runtime: llama.cpp b13547 / stories260K.gguf; dir=D:/dsh/cairnline-runtime/local-model
- prompt: `Once upon a time`; elapsed=665ms; deterministic=true
- output: `"Here?" Asked Jack.
They ran arou`

> TinyStories-260K is a real bundled GGUF language model for offline inference smoke; it is not an instruction-following assistant model. Runtime assets are provisioned separately (scripts/provision-local-model.mjs) and not committed to git; llama.cpp and model are MIT-licensed tiny runtime/model.
