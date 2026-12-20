# Cairnline eval report — m2-dashboard

- version: 0.1.0
- fixtures: 4 (passed 4, failed 0)
- duration: 113 ms

| Fixture | Baseline | Cairnline | Result |
|---|---|---|---|
| dashboard-state-projection — buildDashboardState projects missions/tasks/attempts/evaluations and budget account usage | no UI/state projection; operators must read raw JSONL/events | missions=1; counts={"missions":1,"running":0,"blocked":0,"completed":1,"failed":0}; accounts=1 | PASS |
| dashboard-role-bindings — Dashboard state includes session role bindings from the mission budget coordinator | role bindings only visible inside missions.json/ledger | bindings=m1:eval-s:evaluation, m1:exec-s:execution; accounts=5 | PASS |
| dashboard-html-escaping — Rendered HTML escapes mission goals/ids and contains no executable script tags or external assets | template injection or external script dependency in dashboard HTML | escaped=true; noScriptTags=true; htmlBytes=2310 | PASS |
| dashboard-http-readonly — Dashboard server serves HTML/JSON on localhost, rejects POST/unknown paths, and handles empty state | no live read-only view of missions/budget/evidence | api=200; html=200; unknown=404; POST=405; emptyMissions=0 | PASS |
