> [中文](0028-artifact-pinning.md) | English

# ADR-0028: ArtifactStore Reference Pinning and Pin-aware GC

- Status: Accepted
- Date: 2026-12-20
- Milestone: M2 main body, thirteenth slice (completing reference protection from ADR-0018/0020)

## Background

The ArtifactStore from ADR-0018 and the GC from ADR-0020 only support explicit deletion / cleanup by age and byte quota. If callers forget to exclude artifacts still referenced by active missions before cleanup, evidence or checkpoints may be mistakenly deleted. This ADR adds persistent pins inside ArtifactStore: pinned and unexpired artifacts will not be deleted by GC or ordinary delete.

## Implementation (`src/mission/artifacts.js`)

- Persistence: `<dir>/pins.json` (`{version:1,pins:{<hex>:{ref,hex,owner,reason,pinnedAt,expiresAt}}}`, atomic write); `ArtifactStore` automatically reads it after reload; missing/corrupt files are treated as no pins.
- `pin(ref, {owner='',reason='',expiresAt=null,at=clock}={})`: only accepts existing and format-valid artifacts; writes/overwrites the pin and returns metadata; returns `null` for invalid or nonexistent artifacts.
- `unpin(ref)`: deletes the pin entry (regardless of expiration), returns whether it existed.
- `isPinned(ref,{now=clock}={})`: true only if a pin exists and `expiresAt` is empty / `expiresAt > now`.
- `pins({now=clock,includeExpired=false}={})`: lists active pins (or includes expired ones).
- `delete(ref,{force=false}={})`: returns `false` and does not delete when protected by an active pin; `force:true` forces deletion and cleans up the corresponding pin entry; expired pins do not block deletion. On successful deletion, if a pin exists, that pin is automatically removed.
- `gc({maxAgeMs?,maxBytes?,now?,dryRun?})`:
  1. First clean up expired pin entries (`expiresAt <= now`);
  2. References with active pins and existing artifacts go into `skippedPinned` and are excluded from age cleanup and quota cleanup candidates;
  3. **Byte quota accounting includes bytes of pinned artifacts**: only evict the oldest unpinned artifacts until `pinnedBytes + unpinnedRemaining <= maxBytes` or only pinned remain; if pinned bytes alone already exceed the quota, no pinned artifacts are deleted (returned `remainingBytes` is still the total retained bytes);
  4. Actually delete candidate artifacts (internally `force:true`, since this gc has already determined they are not actively pinned); `dryRun` does not delete but correctly computes include-pinned `remainingBytes/remainingCount`;
  5. Return value adds `skippedPinned`/`skippedPinnedCount`.

## Evidence

- `tests/artifact-pins.test.js` (4/4):
  1. pin/unpin metadata and persistence, expiration determination, rejection of invalid/nonexistent artifacts;
  2. age GC only deletes unpinned, collectible after unpin;
  3. quota GC counts pinned bytes, evicts oldest unpinned, dry-run does not delete; pinned exceeding quota is not deleted either;
  4. active pin rejects ordinary delete; after expiration GC deletes and cleans up stale pin; force delete clears pin.
- `evals/suites/m2-artifact-pins.mjs` → `evals/reports/m2-artifact-pins.{json,md}` (4/4).
- Full repository tests **97/97** (original 93 + 4 from this ADR); other eval suites remain passing.

## Explicitly Not Implemented / Follow-up

- Not yet automatically setting/renewing/releasing pins based on MissionRuntime's active checkpoint/evidence references (currently explicit pin/unpin by callers or future wiring; temporary `expiresAt` can serve as lease-style protection);
- Not yet implemented plugin-level automatic scheduled GC/quota policies, artifact reference counting/reachability analysis;
- Structured compaction backend, basic dashboard, real DSH host + real provider hard-kill recovery end-to-end acceptance remain M2 closure gaps.
