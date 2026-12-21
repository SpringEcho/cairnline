> [中文](0030-basic-dashboard.md) | English

# ADR-0030: Basic Dashboard (Read-Only Local Dashboard + CLI)

- Status: Accepted
- Date: 2026-12-20
- Milestone: M2 main body part fifteen (M2 deliverable: basic dashboard)

## Background

M2 requires providing a basic dashboard. Previously, mission/budget/evaluation status could only be viewed via `cairnline_workflow status` text or by directly reading JSONL; this ADR provides a zero-external-dependency, read-only basic dashboard bound only to localhost by default: server-rendered HTML + `/api/state` JSON, paired with a local CLI.

## Implementation (`src/ui/dashboard.js`, `scripts/dashboard.mjs`)

- `buildDashboardState({runtime, ledger?, coordinator?, now?})`:
  - `missions[]`: id, goal, status, revision, planVersion, blockedReason, tasks (id/goal/status/attemptCount), attempts (id/taskId/epoch/status/workerId/sessionId/error), evaluations (taskId/attemptId/verdict/evaluatorId/reason);
  - `accounts[]`: projected from the BudgetLedger accounts Map as kind/parentId/limits/settled/reserved;
  - `roleBindings[]`: projected from the MissionBudgetCoordinator missions Map as session→role; `counts` counts by status; `generatedAt`.
- `renderDashboardHtml(state)`:
  - Pure server-side HTML, no external scripts/styles/fonts; meta refresh 5s; stat cards, Missions/Attempts/Evaluations/Budget accounts/Role bindings tables; empty-state hints;
  - All mission-controllable content (id/goal/error, etc.) is escaped via `escapeHtml` (`& < > " '`) to prevent template injection; budget is displayed as settled+reserved / limits (unlimited shows ∞); link to `/api/state`.
- `createDashboardServer({runtime, ledger?, coordinator?, host='127.0.0.1', port=0, now?})`:
  - Only `GET`/`HEAD`; `/`, `/index.html` → HTML; `/api/state` → JSON (`cache-control: no-store`); other paths 404; non-GET/HEAD returns 405 + `Allow: GET, HEAD`; exceptions return 500 JSON;
  - Returns a Promise, resolving `{server, host, port, url, close()}` after listening; `port:0` uses an ephemeral port; binds only to `127.0.0.1` by default, no write endpoints, no authentication (local read-only view only).
- `scripts/dashboard.mjs`: `node scripts/dashboard.mjs --data-dir <dir> [--host 127.0.0.1] [--port 4310]`; rebuilds MissionRuntime from `<dir>/mission/events.jsonl`; if `<dir>/ledger/events.jsonl` exists, rebuilds BudgetLedger with JsonlLog; prints the address, gracefully shuts down on SIGINT/SIGTERM.
- Exports `buildDashboardState`, `renderDashboardHtml`, `createDashboardServer` from `src/index.js`.

## Evidence

- `tests/mission-dashboard.test.js` (3/3):
  1. State projection: completed mission, task done, attempt settled, evaluation pass, ledger account limits;
  2. HTML escaping: goal `<script>alert("x")</script> & "quoted"` is escaped, id `m<x>` is escaped, no raw script tags/external scripts;
  3. HTTP: `/api/state` 200 JSON, `/` 200 HTML, unknown path 404, POST 405 + Allow GET, empty state works, close succeeds.
- `evals/suites/m2-dashboard.mjs` → `evals/reports/m2-dashboard.{json,md}` (4/4, additionally covering role bindings/accounts projection).
- Full repository tests **104/104** (original 101 + 3 from this ADR; this ADR and ADR-0029 are delivered in the same batch).
- Other eval suites remain passing.

## Explicitly Not Implemented / Follow-up

- This dashboard is a **standalone local read-only HTML/JSON service + CLI**, not yet embedded in the DSH Web client slot (requires real client plugin/build integration);
- No authentication/authorization (designed as localhost read-only; if exposed beyond local, a reverse proxy with authentication must be placed in front); no write operations/approvals/event stream push (5-second meta refresh polling);
- Does not display artifact metadata/raw ledger event timeline/compaction summaries; end-to-end acceptance of real DSH host + real provider hard-kill recovery is still pending.
