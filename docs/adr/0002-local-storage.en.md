> [中文](0002-local-storage.md) | English

# ADR-0002: Local Storage — JSON Event Log as Source of Truth + SQLite Derived Projection

- Status: Accepted
- Date: 2026-12-19
- Milestone: M0 (implemented in M1)

## Context

Mission state, budget ledger, leases, evidence references, and memory index need to be persisted. Candidates: SQLite only (simple but hard to read, hard to diff, weak auditing); JSON only (readable but weak querying and concurrency); a combination of both.

## Decision

1. **Source of truth**: One **append-only JSONL event log** per mission, located at `$DSH_HOME/cairnline/missions/<missionId>/events.jsonl`. Events carry a monotonic sequence number, timestamp, type, payload, and schema version; writes are appended line by line and flushed to disk (fsync/atomic append) before acknowledging to the caller, following "write first, then act".
2. **Derived projection**: SQLite (WAL) located at `$DSH_HOME/cairnline/cairnline.db`, storing only rebuildable projections and indexes — current mission/task state, leases and heartbeats, budget account views, evidence/evaluation indexes, memory FTS and vector indexes. When the projection is corrupted or stale, it can be rebuilt from the event log (`rebuild-projection` maintenance command, provided in M1).
3. **Single writer**: Each mission has only one leader at a time (lock file/lease); only the leader appends events for that mission. Cross-process reads go through the projection or read-only replay.
4. **Commit boundary**: State transitions and budget settlements are only considered valid after the event log is flushed to disk; the SQLite projection is updated asynchronously/in batches and does not participate in the "whether confirmed" determination.
5. **Artifacts and large objects**: Evidence bodies, patches, and reports go into a content-addressed artifact store (sha256); events store only references and hashes.
6. **Schema evolution**: Event schemas carry version numbers; migrations are done via append-only compatibility rules or explicit migration tools; committed events are never rewritten in place.
7. **Memory data**: Memory records themselves are also stored as JSON events/records, with SQLite used only as a retrieval index; deletion is expressed via tombstone events and index cleanup, with audit trails containing no content.

## Consequences

- Readable, diffable, offline-auditable, replayable; SQLite corruption does not mean data loss.
- Queries go through the projection, requiring projection consistency maintenance; M1 must implement rebuild and reconciliation.
- Logs accumulate: provide archiving/export; cleanup targets only Cairnline's own events (does not touch DSH session logs).
- Scale ceiling is constrained by "single mission rebuild cost"; M1 uses the 100k-event scale as the acceptance reference.
