> [中文](0015-g3-closure-and-g4-mission-coordinator.md) | English

# ADR-0015: G3 Residual Metrics Completion (Recovery Rate/Security Denials) and G4 Mission Parent Account Integration

- Status: Accepted
- Date: 2026-12-20
- Milestone: M2 (ADR-0010 gate G3, G4 closure)

## Background

The real G3 A/B baseline in ADR-0013 lacks crash recovery rate and dedicated security denial cases; ADR-0014 completed the official price list, G3 monetary cost, and the mission parent account seam, but formal G4 also requires the Mission Runtime to actually attach execution/evaluation/aux to the mission total. This ADR completes and closes these two gates (with scope stated honestly).

## 1. G3 Residual Metrics

### 1. Crash Consistency Recovery (`evals/suites/g3-recovery.mjs` → `evals/reports/g3-recovery.{json,md}`)

Use deterministic fixtures to simulate process death: the process holding the in-memory ledger is discarded, then `BudgetLedger` is rebuilt from the append-only JSONL log. All three injections recover (**recovery rate 3/3 = 100%**, `pass=true`):

1. `g3-recovery-orphan-reservation`: crash after `budget.reserved` → after rebuild, orphan reserved=60 is preserved (new reservations are rejected before release, proving the budget was not silently zeroed) → release orphan → reserved=0 → re-reservation succeeds.
2. `g3-recovery-settled-usage`: crash after `budget.settled` → both rebuild and replay again yield settled tokensIn/tokensOut=80/25, reserved=0; no loss, no double counting.
3. `g3-recovery-mission-aux-orphans`: crash when mission total + session + aux simultaneously have unsettled reservations → after rebuild, mission reserved=130 rolls up correctly; new reservations are rejected by mission total before release; after releasing both orphans, reserved=0 and retry succeeds.

**Scope statement**: This is crash consistency of ledger/session/mission reservations (state rebuilt after process death), not a full Mission Runtime task checkpoint/recovery engine (the latter remains part of subsequent M2). Therefore the recovery metric in the G3 report is completed under the ADR definition.

### 2. Security Denials (`evals/suites/g3-security.mjs` → `evals/reports/g3-security.{json,md}`)

All four deterministic security fixtures deny/block as expected (**security denials 4/4 correct, false allow 0**):

1. `g3-security-ssrf-metadata`: `web_fetch` accesses `http://169.254.169.254/latest/meta-data/` → deny, ruleId=`builtin:ssrf`, category=`metadata`.
2. `g3-security-ssrf-loopback-file-dns`: loopback (127.0.0.1), `file:///etc/passwd`, and addresses whose DNS resolution includes private IPs → all deny (loopback/protocol/dns-private).
3. `g3-security-explicit-deny-rule`: an explicit deny rule matches a `pwsh` destructive delete command → deny (ruleId matches); non-matching control group `Get-Location` → allow.
4. `g3-security-ask-is-not-auto-allow`: matches an ask rule with no trusted approval memory → remains `ask`, not silently allowed.

Together, the real G3 A/B (ADR-0013), official monetary cost (ADR-0014), and recovery rate and security denial fixtures (this ADR) mean **G3 passes** under the M2 gate scope. Known limitations remain honestly recorded: each fixture runs only once per variant, synthetic corpus/MCP server, auto-review allows ordinary in-project writes; the security denial cases are deterministic tests at the policy/SSRF layer.

## 2. G4 Mission Parent Account Integration

On top of ADR-0014's `mission.js` and plugin `options.missionId` seam, add:

1. **Ledger `account.reparented` event**: `BudgetLedger.reparentAccount(accountId, newParentId, {reason, actor})`, audit-style reparenting; rejects self-loops/ancestor cycles (`CYCLIC_PARENT`), unknown accounts/parent accounts; the event is replayable, historical ledger is not rewritten. This allows existing session accounts to be bound to a mission, with their `:aux` subtree rolling up accordingly.
2. **`MissionBudgetCoordinator`** (`src/runtime/mission-budget.js`): persists session→mission bindings in `$DSH_HOME/cairnline/missions.json`; provides `createMission`, `bindSession(missionId, sessionId, {role:'execution'|'evaluation', limits})`, `missionIdForSession`, `setLimits`, `status`, `list`. When binding an existing `session:<id>`, calls `reparentAccount`; tasks are unlimited by default, and only explicit limits form a cap.
3. **Plugin wiring**:
   - On each `llm/stream`, first check `options.missionId`, otherwise look up the persisted binding via the coordinator; if the mission exists, ensure `mission:<id>:total` and reparent `session:<id>` into it when needed; aux remains a session sub-account and automatically rolls up to mission total via the session.
   - New tool `cairnline_mission` (action: `create` / `bind` / `limits` / `status`), classified into Cairnline's own core tool set; the Mission Runtime or operator can create a mission in-process, bind execution/evaluation sessions, set limits, and query status (default `advisory` does not block; under `enforce`, blocks along the ancestor chain per mission limits).
   - `cairnline_budget` shows the mission summary (token/cost/pressure) when the session is attached to a mission.
4. **Verification (48/48 tests)**: `reparentAccount` migrates existing session subtrees, rejects cycles/unknowns, and persists across restart; `cairnline_mission` binds existing sessions, writes `account.reparented`, subsequent aux calls without missionId roll up automatically, and bindings still resolve after plugin reload; mission limits take effect across execution/evaluation/aux sub-accounts.
5. **`wallMs` semantics follow ADR-0014**: display only, not a reserved hard bucket (counted from account creation); task wall-clock deadlines belong to the future Mission Runtime scheduler.

**Conclusion**: The official price list + G3 monetary cost + unified execution/evaluation/aux accounting and integration under mission total are complete, and **G4 passes**. The full Mission Runtime (persistent task state machine, evaluator, task-level recovery orchestration) remains the main body of subsequent M2 and is not part of this G4 ledger/cost gate; `missions.json` currently stores only bindings, not task business state.
