> [中文](m2-acceptance.md) | English

# M2 Acceptance Report (0.2.0-alpha.0)

- Date: 2026-12-20
- Conclusion: **M2 closed per declared scope**. ADR-0010 four gates G1–G4 passed (ADR-0013/0014/0015); Mission Runtime slices ADR-0016–0031 delivered; real DSH headless host hard-kill recovery acceptance **PASS (9/9 checks)**, falseCompletionRate=0; full repository tests **106/106**, 19 eval suites passed.

## 1. ADR-0010 Gates (M2 Mandatory)

| Gate | Result | Evidence |
|---|---|---|
| G1 Skill catalog compression/progressive disclosure | Passed (Option A; automatic top-k deferred to future) | ADR-0013; `evals/reports/m2-gates.*`, `ab-smoke` |
| G2 Adaptive token calibration | Passed (mean error target; exact tokenizer deferred to future) | ADR-0014; `evals/reports/m2-gates.*`, `validate-calibration` |
| G3 Real vanilla DSH A/B baseline + cost + recovery + security | Passed (declared scope; real DeepSeek API) | ADR-0014/0015; real cost ¥1.139038; recovery 3/3; security 4/4 |
| G4 Official peak/off-peak pricing + mission parent account | Passed | ADR-0015; `budget/mission`, `missions.json` |

## 2. Mission Runtime Slices (ADR-0016–0031)

- ADR-0016 Event-sourced state machine/CAS/epoch/evaluation/retry/orphan/budget binding
- ADR-0017 EffectLedger + MissionDriver + Function adapter
- ADR-0018 ArtifactStore + structured Handoff + checkpoint/evidence validation
- ADR-0019 DSH subagent worker/evaluator adapter (FakeSubagents verification)
- ADR-0020 workspaceCommit git validation + ArtifactStore stats/delete/gc
- ADR-0021 Automatic tool→effect interception + attempt session binding
- ADR-0022 Plugin-level MissionRuntime/cairnline_workflow/tools/execute wiring
- ADR-0023 Opt-in 85/15 execution/evaluation role budget sub-accounts
- ADR-0024 Automatic blocked on budget exhaustion (evaluator-budget-exhausted/budget-exhausted) + role parent fix
- ADR-0025 MissionSupervisor tick (orphan recovery, automatic resume on budget recovery, optional driver, timer)
- ADR-0026 cairnline_workflow role-based action ACL (opt-in)
- ADR-0027 Evaluator read-only tool deny-set + immediate refresh after binding (opt-in)
- ADR-0028 ArtifactStore pin/unpin + pin-aware GC (quota counts pinned bytes)
- ADR-0029 Structured compaction summary backend (deterministic, budget-bounded, machine facts/evidence/tail verbatim)
- ADR-0030 Basic read-only dashboard (localhost HTML/JSON + `scripts/dashboard.mjs`)
- ADR-0031 Plugin startup auto-recovery + real DSH Host hard-kill recovery acceptance

## 3. M2 Exit Criteria Item by Item

| Exit Condition | Status | Evidence |
|---|---|---|
| All four ADR-0010 gates have reproducible evidence | Achieved (declared scope) | See §1 |
| After hard-killing Host, can automatically recover to a continuable state | Achieved | `scripts/m2-recovery-smoke.mjs`: real DSH 0.3.0-rc.2 headless + local bundle; attempt active when Host #1 SIGKILL; on Host #2 startup plugin `autoRecoverOnStart` automatically orphans expired attempt before tool calls; new epoch claim succeeds |
| And completes an example task | Achieved | Host #2 real DSH tool calls: claim(epoch2) → submit → evaluate(pass) → status; `mission.completed`, events 13 |
| False completion rate is measured | Achieved | `completedTasks=1, passWithEvidence=1, passWithoutEvidence=0, falseCompletionRate=0` |
| Completion must carry evidence | Achieved | evaluation `pass` carries `sha256:aaa…`, evidenceCount=1; report `evals/reports/m2-host-recovery.{json,md}` |

## 4. Real Host Recovery Report Summary

- Environment: DSH 0.3.0-rc.2 / Node v26.15.0 / temporary DSH_HOME + headless profile + `dsh plugin add` local bundle.
- Provider: deterministic loopback scripted Messages service (not a real API provider; real API A/B see G3).
- Before hard kill: 6 mission events, including `mission.started`, `attempt.started`, no `mission.completed`.
- After hard kill: Host #2 exit 0; `attempt.orphaned` reason `lease-expired`; two claims `1:worker-session-1:mock-worker-1` / `2:worker-session-2:mock-worker-2`; `mission.completed`; task pass; evaluation pass + evidence.
- Script assertions 9/9 PASS; see `evals/reports/m2-host-recovery.md` for details.

## 5. Known Limitations and Follow-ups (Do Not Block Closure of This M2 Declared Scope)

- Real Host acceptance uses a scripted provider; no hard-kill recovery run with a real API provider (G3 real provider A/B is gate evidence).
- Structured compaction is a standalone summary backend (ADR-0029), not yet registered as a DSH `CompactionEngine` replacing `compaction-basic`; not connected to LLM free-form summarization/seq queries.
- Basic dashboard is a standalone local read-only HTML/JSON service + CLI (ADR-0030), not yet embedded in DSH Web client slot; no authentication/write operations/event push.
- `MissionSupervisor` timer does not auto-start; no multi-instance single-writer lock; no automatic budget increase/retry policy; startup auto-recovery only reclaims expired leases.
- ACP/CLI/container adapters, parallel DAG, merge queue, HITL, worktree/container isolation are M3 follow-ups.
- Exact tokenizer and automatic top-k skill retrieval are deferred to future versions per ADR-0013/0014.
