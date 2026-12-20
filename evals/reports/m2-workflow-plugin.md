# Cairnline eval report — m2-workflow-plugin

- version: 0.1.0
- fixtures: 4 (passed 4, failed 0)
- duration: 476 ms

| Fixture | Baseline | Cairnline | Result |
|---|---|---|---|
| plugin-workflow-lifecycle-budget — cairnline_workflow tool drives create/plan/arm/start/claim/submit/evaluate/status and binds session under mission budget envelope | workflow state is library-only, not controllable from plugin tools | claimed=att_2c11678751c04bfab907; sessionBoundToMission=true; submitted=true; evaluated=true; final=completed | PASS |
| plugin-tools-execute-auto-effect — tools/execute listener records intent/commit effects for a session claimed to an active attempt and refuses committed replay before next() | DSH tool calls not tied to mission effects | listeners=1; nextCalls=1; effects=1/1; tool=pwsh; replay=EFFECT_REPLAYED | PASS |
| plugin-tools-execute-passthrough-readonly — tools/execute passes through non-mission sessions and read-only tools without recording effects | interceptor records unrelated/read-only calls or charges budget | nextCalls=2; effectEvents=0; budgetEventsInMissionLog=0 | PASS |
| plugin-workflow-orphan-recovery-and-cancel — workflow claim with tiny lease + recover orphans via tool; cancel prevents further tools/execute interception | orphan attempt not recoverable; cancelled mission still intercepts tools | recovered=true; readyAfterRecover=true; secondClaimEpoch=2; final=cancelled; passthroughAfterCancel=true | PASS |
