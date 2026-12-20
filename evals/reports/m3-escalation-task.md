# Cairnline eval report — m3-escalation-task

- version: 0.1.0
- fixtures: 2 (passed 2, failed 0)
- duration: 10966 ms

| Fixture | Baseline | Cairnline | Result |
|---|---|---|---|
| escalation-notify-task — onEscalation notifies once per open escalation; conflictTaskFor returns bounded descriptor; reuse does not re-notify | no push notification or bounded conflict task for HITL solver | notified=1 (esc:two); task=conflict-task:two; actions=read,edit,test; reusedNoNotify=true | PASS |
| escalation-task-cleared-after-resolve — Throwing onEscalation is isolated; conflictTaskFor becomes null after resolver completes merge | notifier failure breaks conflict handling or task stays open after resolve | first=conflict; notifyCalls=1; hadTask=true; retry=merged; taskAfterResolve=null | PASS |
