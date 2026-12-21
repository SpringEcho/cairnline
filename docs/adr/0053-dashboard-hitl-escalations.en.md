> [中文](0053-dashboard-hitl-escalations.md) | English

# ADR-0053: Dashboard HITL Conflict Escalation View + Manual Resolution Form/Endpoint (M3 Slice 21)

- Status: Accepted; Date: 2026-12-20; Milestone: M3 `0.3.0-alpha.0` in progress

## Implementation (`src/ui/dashboard.js`)

- `buildDashboardState({runtime, ledger?, coordinator?, mergeQueue?, now?})` adds:
  - `escalations`: mergeQueue.escalationsList() (id/itemId/conflicts/status/resolvedBy/note/resolvedAt);
  - `conflictMissions`: mergeQueue.status().conflictMissions.
- `renderDashboardHtml` adds a "HITL conflict escalations" table:
  - open escalation shows conflicting files, status open, and an HTML form `POST /api/escalations/<itemId>/resolve` (resolvedBy defaults to human, note input field, Resolve button; fields escaped via escapeHtml);
  - resolved escalation shows `resolvedBy: note` and no longer shows the form;
  - no escalation shows an empty-state hint.
- `createDashboardServer({..., mergeQueue?})`:
  - adds `POST /api/escalations/:itemId/resolve`: available only when mergeQueue is mounted and resolveEscalation is provided; reads JSON or application/x-www-form-urlencoded body (limit 64KB, 413 if exceeded); calls `mergeQueue.resolveEscalation(itemId,{resolvedBy,note})` → success 303 redirect `/` (no-store), no open escalation 404, mergeQueue not mounted 404;
  - other non-GET/HEAD requests still 405; `/api/state` includes escalations/conflictMissions.
- Evidence: `tests/dashboard-hitl.test.js` 2/2 (state/HTML form; POST urldecoded resolve 303, escalation resolved by alice/note, HTML no longer shows form, unknown/unattached 404); `tests/mission-dashboard.test.js` 3/3 remains passing (GET/405/escaping/empty state); full repository tests 163/163.

## Not Implemented / Scope

- Dashboard is still a standalone local service (not a DSH Web slot); CLI `scripts/dashboard.mjs` does not yet automatically mount the queueFile's MergeQueue; no authentication/CSRF (localhost-only design); POST only records manual escalation resolution and does not drive actual completion of the conflict mission or notifications; self-contained container runtime/actual execution/adapter, bundling of local small models, and remaining 0.3.0-beta items are still pending.

> 2026-12-20 hardening (ADR-0054): the resolve endpoint now requires a random token + Origin/Sec-Fetch-Site validation by default, and resolveEscalation goes through the MergeQueue file lock; the original "no authentication/no CSRF" description is outdated.
