# Cairnline eval report — m2-artifact-pins

- version: 0.1.0
- fixtures: 4 (passed 4, failed 0)
- duration: 146 ms

| Fixture | Baseline | Cairnline | Result |
|---|---|---|---|
| artifact-pin-persist-unpin — pin persists owner/reason/expiry in pins.json across store reopen; expiration is respected; unpin removes protection | unpinned artifacts can be collected by age/quota; pins have no metadata/persistence | persisted=true; expiresAtRespected=true; unpinPersisted=true; invalidRejected=true | PASS |
| artifact-pin-age-gc — age GC removes unpinned artifact, skips pinned one, and collects it after unpin | age GC deletes evidence still in use | firstRemoved=1 (unpinned); skippedPinned=1; afterUnpinRemoved=1 | PASS |
| artifact-pin-quota-gc — byte quota counts pinned bytes, evicts only unpinned oldest artifacts, and never evicts pinned even if over quota | quota evicts pinned oldest artifact or ignores pinned bytes | dryRemoved=2; realRemoved=2; remainingBytes=100; tightRemoved=0; pinnedKept=true | PASS |
| artifact-pin-delete-expiry-force — pinned artifact rejects non-forced delete; expired pins stop protection and gc prunes them; force delete clears pin | delete ignores pins or leaves stale pin entries | nonForcedRejected=true; expired=true; gcPruned=true; forceClearedPin=true | PASS |
