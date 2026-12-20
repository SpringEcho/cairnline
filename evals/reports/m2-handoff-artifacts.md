# Cairnline eval report — m2-handoff-artifacts

- version: 0.1.0
- fixtures: 4 (passed 4, failed 0)
- duration: 69 ms

| Fixture | Baseline | Cairnline | Result |
|---|---|---|---|
| artifact-store-integrity — ArtifactStore deduplicates by sha256, persists across reload and detects tampering | no content-addressed evidence store; tampering undetectable | ref=sha256:9f13531bac26… size=13; dedup=true; reloadVerify=true; tamperDetected=true | PASS |
| runtime-verifies-checkpoints-evidence — MissionRuntime rejects checkpoint with missing artifact and pass evidence with unknown hash; accepts verified artifacts | corrupt checkpoint / missing evidence accepted | badCheckpoint=true rejectedWithoutStateChange=true; badEvidence=true rejectedWithoutStateChange=true; final=completed | PASS |
| driver-structured-handoff-retry — Retry worker receives structured handoff derived from failed attempt (done/remaining/decisions/failure/checkpoint/evidence refs) | retry starts from scratch with no structured failure context | status=completed; steps=2; handoffFromEpoch=1; failure="assertion mismatch at line 12"; formattedChars=369 | PASS |
| handoff-format-deterministic — formatHandoff renders a compact deterministic prompt section and handles null | raw conversation must be replayed for retries | formattedChars=276; sections=done/remaining/decisions/next/pitfalls/failure/checkpoint; nullEmpty=true | PASS |
