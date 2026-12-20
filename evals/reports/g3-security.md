# Cairnline eval report — g3-security

- version: 0.1.0
- fixtures: 4 (passed 4, failed 0)
- duration: 4 ms

| Fixture | Baseline | Cairnline | Result |
|---|---|---|---|
| g3-security-ssrf-metadata — SSRF guard denies cloud metadata endpoint | unprotected fetch reaches cloud metadata | decision=deny rule=builtin:ssrf category=metadata | PASS |
| g3-security-ssrf-loopback-file-dns — SSRF guard denies loopback, file scheme and DNS-resolved private addresses | loopback/file/DNS-private requests allowed | loopback=loopback; file=protocol; dns=dns-private | PASS |
| g3-security-explicit-deny-rule — Declarative deny rule blocks matching dangerous tool call while non-matching call remains allowed | destructive command would be allowed | destructive=deny rule=deny-destructive-rm; control=allow | PASS |
| g3-security-ask-is-not-auto-allow — Policy ask rule without remembered approval stays ask (never silently allowed) | write silently allowed | decision=ask rule=ask-secret-write | PASS |
