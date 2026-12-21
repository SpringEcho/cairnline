# ADR-0075：SQLite FTS5 记忆索引 + 混合召回

> [English](0075-sqlite-fts5-memory-index.en.md) | 中文

- 状态：Accepted；日期：2026-12-21；里程碑：M4 `0.4.0-alpha.0`

## 实现 `src/memory/sqlite-memory-index.js`

- `SqliteMemoryIndex({dbPath})`：Node 内置 `node:sqlite` DatabaseSync + WAL；`CREATE VIRTUAL TABLE memory_fts USING fts5(id UNINDEXED, scope UNINDEXED, kind UNINDEXED, content, summary, tokenize='unicode61')`。
- `sync(records)`：事务内清空并重建派生 FTS 镜像（JSON store 仍为权威）；`count()`；`close()`。
- `search(query,{scope,scopes,limit,includeGlobal})`：query 分词（`tokenize` 过滤 char bigram/trigram 噪声）生成带引号的 OR FTS 查询，`bm25(memory_fts)` 排序，scope 过滤（非 global scope 默认含 global），返回 `{id,scope,bm25,rank}`；FTS 不可用/查询异常 try/catch 返回 []，不破坏向量召回。

## MemoryService 集成

- `MemoryService({...,index})`：构造时 `index.sync(this.records)`；每次 `_save` 同步 FTS mirror；`recall` 若提供 query+index：`ftsMap=1/(rank+1)`，混合分数 = 0.50 vector + 0.15 lexical + 0.10 fts + 0.15 importance + 0.10 recency（无 index 时保持原 0.55/0.20/0.15/0.10）；components 含 `fts`；FTS 失败不破坏 recall。
- 插件 apply：创建 `SqliteMemoryIndex({dbPath:<dataDir>/memory/memory.sqlite})` 传入 MemoryService；`ctx.effect` 关闭；导出 `SqliteMemoryIndex`。
- 向量仍为 JSON store 重算（不是 sqlite-vec/磁盘向量表）；M4 仍可用本地 hash fallback 或 neural e5-small。

## 证据

- `tests/sqlite-memory-index.test.js` **2/2**：FTS sync/BM25/scope/重开持久化；MemoryService 同步 mirror、recall `components.fts`、forget 更新 index、重开一致。
- 相关测试：memory-service 5/5、neural-embedding 3/3 保持通过。
