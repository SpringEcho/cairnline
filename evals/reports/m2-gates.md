# Cairnline eval report — m2-gates

- version: 0.2.0-pre
- fixtures: 4 (passed 4, failed 0)
- duration: 21 ms

| Fixture | Baseline | Cairnline | Result |
|---|---|---|---|
| g1-incident-replay-no-lockout — Incident traffic shape (7x470k main + 9x165k aux) fits M1.1 defaults and rolls up | M1.0: 5M main pool + same-pool auto-review; 16 calls used 4.87M and step 8 was denied | 0 failures; total 4775000; own 3290000; aux 1485000; remaining 95225000 | PASS |
| g2-aux-sublimit — Auxiliary child sub-limit defaults to 20% of the session envelope | old repair: aux account had its own independent 100M envelope | aux limit 20000000; second reserve denied at session:s:aux | PASS |
| g3-parent-total-cap — Parent total cap covers main + aux and cannot be bypassed by alternating accounts | without rollup: 50 x 4M across main+aux would be accepted (200M) | 25 accepted (100000000); next denied on session:s (tokensIn); own 52000000, aux 48000000 | PASS |
| g4-manual-recovery-audited — Raising the parent limit is an explicit audited event and unlocks a new reservation | M1.0: account limit frozen at first open; no audited recovery path | denied=true; after limit_changed reservation ok=true | PASS |
