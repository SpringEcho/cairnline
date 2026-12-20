# Cairnline eval report — m2-supervisor

- version: 0.1.0
- fixtures: 4 (passed 4, failed 0)
- duration: 28 ms

| Fixture | Baseline | Cairnline | Result |
|---|---|---|---|
| supervisor-budget-auto-resume — Supervisor auto-resumes budget-blocked mission only after failing bucket gains headroom; timer start/stop idempotent | blocked mission never resumes after limit increase | beforeRaiseStatus=blocked; afterRaiseResumed=m1; final=running; timer=true | PASS |
| supervisor-nonbudget-blocks-untouched — Supervisor never auto-resumes non-budget blocked, malformed budget-blocked, or terminal missions | supervisor blindly resumes every blocked mission | resumed=0; human=blocked/needs-human; malformed=blocked; terminal=cancelled | PASS |
| supervisor-orphan-recovery-and-drive — Tick recovers orphaned lease then drives task to completion with new epoch attempt | orphan lease stays active forever; no scheduler drives ready task | recovered=1; driven=completed/1; attempts=orphaned->settled; taskAttemptCount=2 | PASS |
| supervisor-multi-mission-isolation — Tick drives multiple running missions; a permanent worker failure in one does not stop the other completing | one failing mission aborts scheduler tick for all missions | driven=m-fail:failed:1, m-ok:completed:1; errors=0 | PASS |
