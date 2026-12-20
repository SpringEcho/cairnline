# M3 external API adapter acceptance

- generated: 2026-12-20T14:35:53.893Z
- result: **PASS**

| Check | Result |
|---|---|
| externalRouteSelected | PASS |
| realHttpLoopbackCall | PASS |
| bearerAuthSent | PASS |
| contentParsed | PASS |
| usageParsed | PASS |

- route=external model=external-test-model endpoint=http://127.0.0.1:57540/v1
- reply=`external loopback reply` usage={"prompt_tokens":12,"completion_tokens":4,"total_tokens":16}

> No external provider credential exists in this environment (DEEPSEEK_API_KEY/OPENAI_API_KEY/ALIYUN_BAILIAN_API_KEY absent), so a live third-party provider call is not claimed. The external adapter/router path is exercised over a real TCP HTTP loopback server; local model real inference is covered by ADR-0061.
