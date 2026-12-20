# Cairnline eval report — m2-dsh-adapters

- version: 0.1.0
- fixtures: 4 (passed 4, failed 0)
- duration: 41 ms

| Fixture | Baseline | Cairnline | Result |
|---|---|---|---|
| dsh-worker-structured-result — DshSubagentWorkerAdapter starts caller-delivery activation with task+handoff prompt and parses structured result | no real worker adapter; manual prompt and result handling | activation delivery=caller; promptChars=365; output files=a.js; checkpoint.sessionSeq=4; disposed=1 | PASS |
| dsh-worker-text-fallback-and-failure-dispose — DshSubagentWorkerAdapter joins text blocks, maps failure stopReason to SUBAGENT_FAILED, and always disposes | failed activation leaks resources or hides stopReason | textJoined=true; failureCode=SUBAGENT_FAILED; disposed=2 | PASS |
| dsh-evaluator-json-and-evidence — DshSubagentEvaluator parses structured and fenced JSON, synthesizes artifact evidence for passes, rejects invalid verdicts, disposes each activation | evaluator must supply its own evidence; invalid judge output accepted | passEvidence=sha256:3c146113f63f… stored=true; failReason=lint errors; invalidCode=INVALID_EVALUATION; disposed=3 | PASS |
| dsh-adapters-driver-retry-e2e — MissionDriver with DSH subagent adapters retries a failed evaluation, feeds structured handoff to retry worker, completes with artifact-backed evidence | manual orchestration only; no real activation lifecycle | status=completed; steps=2; retries=1; workerActivations=2; evaluatorActivations=2; handoffDelivered=true; evidenceVerified=true | PASS |
