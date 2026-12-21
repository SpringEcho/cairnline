> [中文](0075-sqlite-fts5-memory-index.md) | English

# ADR-0075: SQLite FTS5 Memory Index + Hybrid Recall

- Status: Accepted; Date: 2026-12-21; Milestone: M4 `0.4.0-alpha.0`

## Implement `src/memory/sqlite-memory-index.js`

- `SqliteMemoryIndex({dbPath})`: Node built-in `node:sqlite` DatabaseSync + WAL; `CREATE VIRTUAL TABLE memory_fts USING fts5(id UNINDEXED, scope UNINDEXED, kind UNINDEXED, content, summary, tokenize='unicode61')`.
- `sync(records)`: Within a transaction, clear and rebuild the derived FTS mirror (the JSON store remains authoritative); `count()`; `close()`.
- `search(query,{scope,scopes,limit,includeGlobal})`: query tokenization (`tokenize` filters char bigram/trigram noise) generates a quoted OR FTS query, sorted by `bm25(memory_fts)`, scope filtering (non-global scope includes global by default), returns `{id,scope,bm25,rank}`; if FTS is unavailable or the query throws, try/catch returns [] without breaking vector recall.

## MemoryService Integration

- `MemoryService({...,index})`: on construction `index.sync(this.records)`; each `_save` syncs the FTS mirror; in `recall`, if query+index are provided: `ftsMap=1/(rank+1)`, hybrid score = 0.50 vector + 0.15 lexical + 0.10 fts + 0.15 importance + 0.10 recency (without index, keep the original 0.55/0.20/0.15/0.10); components include `fts`; FTS failure does not break recall.
- Plugin apply: create `SqliteMemoryIndex({dbPath:<dataDir>/memory/memory.sqlite})` and pass it to MemoryService; close via `ctx.effect`; export `SqliteMemoryIndex`.
- Vectors are still recomputed from the JSON store (not sqlite-vec/on-disk vector tables); M4 can still use the local hash fallback or neural e5-small.

## Evidence

- `tests/sqlite-memory-index.test.js` **2/2**: FTS sync/BM25/scope/reopen persistence; MemoryService syncs mirror, recall `components.fts`, forget updates index, reopen is consistent.
- Related tests: memory-service 5/5, neural-embedding 3/3 remain passing.
