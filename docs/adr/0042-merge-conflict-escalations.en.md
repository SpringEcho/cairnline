> [中文](0042-merge-conflict-escalations.md) | English

# ADR-0042: MergeQueue Conflict Escalation/HITL Records (M3 Slice 11)

- Status: Accepted; Date: 2026-12-20; Milestone: M3 `0.3.0-alpha.0` in progress

## Implementation

- `MergeQueue` adds a persistent `escalations` collection (saved in queueFile, restored on construction/`_reload`).
- When a conflict is unresolved (no resolver, or resolver returns false/throws), `_openEscalation(item, conflicts)` is called:
  - An open escalation for the same item.id is reused/updated with conflicts; otherwise a new one is added: `{id:'esc:<itemId>', itemId, ref, taskId, attemptId, conflicts, status:'open', createdAt, resolvedBy:null, note:'', resolvedAt:null}`;
  - The conflict result includes a copy of `escalation`.
- When the resolver successfully completes the merge commit, `resolveEscalation(item.id,{resolvedBy:'resolver', note:'conflicts resolved by resolver'})` is called automatically (recording resolvedAt).
- API: `escalationsList()` returns copies; `resolveEscalation(itemId,{resolvedBy='human', note='', at=Date.now()})` marks the first/matching open escalation as resolved and returns a copy, or returns null if no match; `status().escalations` also includes them.
- Evidence: `tests/merge-escalation.test.js` 3/3; `evals/suites/m3-merge-escalation.mjs` 3/3 → `evals/reports/m3-merge-escalation.{json,md}`; full repository tests 145/145.

## Not Implemented

- No automatic creation of conflict resolution tasks or HITL UI/approval flow; escalations are only recorded and do not drive MissionRuntime tasks or notifications;
- Self-contained container backend/actual container execution/adapter, bundling of local small models, plugin automatic supervisor timer/multi-instance lock, task board cross-process lock, full parallel repair end-to-end acceptance.
