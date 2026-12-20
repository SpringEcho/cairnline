# Cairnline eval report — m3-model-client

- version: 0.1.0
- fixtures: 4 (passed 4, failed 0)
- duration: 187 ms

| Fixture | Baseline | Cairnline | Result |
|---|---|---|---|
| model-client-chat-success — OpenAI-compatible chat POST sends model/messages/auth and parses content/usage | only route selection exists; no model API invocation | content="hello back"; usage={"prompt_tokens":5,"completion_tokens":2}; url=/v1/chat/completions; authHeaderSet=true | PASS |
| model-client-http-errors — Non-2xx -> MODEL_HTTP_ERROR with status; invalid response -> MODEL_INVALID_RESPONSE | HTTP errors or malformed model payloads surface as opaque failures | http=MODEL_HTTP_ERROR/502; shape=MODEL_INVALID_RESPONSE | PASS |
| model-client-timeout — Slow model server is aborted with transient MODEL_TIMEOUT | hung model request blocks worker indefinitely | code=MODEL_TIMEOUT; elapsedMs=68; classification=transient | PASS |
| model-client-validation-injectable — Constructor validates baseUrl/model and supports injected fetchImpl/output_text | missing option validation or non-injectable fetch | invalidRejected=true; content="fake"; url=http://x/v1/chat/completions | PASS |
