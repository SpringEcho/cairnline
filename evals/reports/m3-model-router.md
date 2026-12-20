# Cairnline eval report — m3-model-router

- version: 0.1.0
- fixtures: 3 (passed 3, failed 0)
- duration: 1 ms

| Fixture | Baseline | Cairnline | Result |
|---|---|---|---|
| model-router-local-then-fallback — auto prefers healthy local; local unavailable/disabled falls back to external with tried log | no local-model route selection or fallback telemetry | first=local; fallback=external tried=local:unavailable; disabledLocal=>external | PASS |
| model-router-explicit-and-strict — Explicit route honors fallback; fallback none blocks with MODEL_UNAVAILABLE | strict local request silently falls back or throws unstructured error | explicit=external; strictCode=MODEL_UNAVAILABLE; externalPreferred=external | PASS |
| model-router-unavailable-status-cache — No usable route throws structured MODEL_UNAVAILABLE; status is cached | no routes reports success or probes repeatedly | code=MODEL_UNAVAILABLE; tried=2; cacheStable=true; externalOnly=external | PASS |
