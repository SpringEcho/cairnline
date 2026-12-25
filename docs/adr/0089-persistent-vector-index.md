# ADR-0089：SQLite 持久向量索引（BLOB + 暴力余弦，sqlite-vec 等价本地方案）

- 状态：Accepted
- 日期：2026-12-25
- 里程碑：M4 `0.4.0-alpha.0`

## 背景

`MemoryService`（ADR-0068）的混合召回依赖 passage 向量，但向量只存在于进程内 `_vectors`（按 `kind:sha256(内容)` 缓存，上限 4096 条）。JSON store 只保存记录本身，因此每次新建服务实例（进程重启、测试重开、CLI 再次进入）都要对全部候选记录重新调用 embedder：neural e5-small 本地 ONNX 推理开销明显，外部 embedding 还要联网与付费。`SqliteMemoryIndex`（ADR-0075）只提供 FTS5 关键词索引，M4 缺口记录为「sqlite-vec 持久向量未做/用等价本地方案」。

约束：

- 不新增 npm 依赖：使用 Node 内置 `node:sqlite` 的 `DatabaseSync`（本仓库要求 Node ≥ 24.22.3，运行时内置）。
- `records.json` 仍是权威存储；任何 SQLite 表都是可重建的派生缓存，丢失/损坏后可重建，不承载唯一数据。
- 既有构造 `new MemoryService({ index: SqliteMemoryIndex })` 与既有测试必须保持兼容；`_vectors` 内存缓存保留。
- 本切片不改 `src/index.js`（主线接线）、`package.json`、README、`docs/m4-gates.md`。

## 选项

- **选项 A：引入 sqlite-vec 可加载扩展。** 优点：SQL 内 ANN/向量运算，性能上限高。缺点：新增原生二进制与平台矩阵、Windows/离线分发复杂、`node:sqlite` 默认不加载扩展、加载失败要另写降级路径；本地记忆规模用不上 ANN。**未采用**（保留为 `SqliteVectorIndex` 接口背后的可替换实现）。
- **选项 B：SQLite 表逐条存 Float32 BLOB，查询时用 `Float32Array` 点积做暴力余弦。** 优点：零依赖、与 FTS 索引同一 SQLite 文件与 WAL/事务模式、排序分数可解释、结果确定可测、可随时 `reset`/重建。缺点：每次查询 O(n·d)，不是 ANN；n 很大时慢。**采用。**
- **选项 C：把 `_vectors` 缓存落地为 JSON/自定义二进制文件。** 优点：实现简单。缺点：孤儿清理/范围过滤/原子写都要另造轮子，与 FTS 索引割裂，模型/维度一致性仍需一套元数据。**未采用。**
- **选项 D：保持现状每次重算。** 优点：零新增状态。缺点：重启重复嵌入的问题未解决，M4 缺口未收口。**未采用。**

## 决定

### 1. `src/memory/sqlite-vector-index.js` — `SqliteVectorIndex`

`node:sqlite` 打开方式与 `SqliteMemoryIndex` 一致：`DatabaseSync(dbPath)` → `PRAGMA busy_timeout = 5000; journal_mode = WAL; synchronous = NORMAL;`；写操作 `BEGIN IMMEDIATE` 事务，失败 `ROLLBACK`；`close()` 幂等。驱动在模块加载时用 `process.getBuiltinModule('node:sqlite')` 解析（`createRequire` 兜底），构造参数 `DatabaseSync` 可注入（测试模拟驱动缺失/打开失败）。

表结构（与任务约定一致，另加三列索引与 meta 表）：

```sql
CREATE TABLE IF NOT EXISTS vectors (
  id TEXT PRIMARY KEY,        -- MemoryService 记录 id
  scope TEXT,                 -- mission / project / global
  kind TEXT,                  -- episodic / semantic / procedural / preference
  dim INTEGER,                -- 向量维度（= BLOB 字节数 / 4）
  vector BLOB NOT NULL,       -- Float32Array 小端字节，dim*4 字节
  updatedAt INTEGER           -- 向量写入/重算时间
);
CREATE INDEX IF NOT EXISTS vectors_scope_idx ON vectors(scope);
CREATE INDEX IF NOT EXISTS vectors_kind_idx  ON vectors(kind);
CREATE INDEX IF NOT EXISTS vectors_dim_idx   ON vectors(dim);
CREATE TABLE IF NOT EXISTS vector_meta (key TEXT PRIMARY KEY, value TEXT); -- modelKey / dim / updatedAt
```

接口：

- `new SqliteVectorIndex({ dbPath, modelKey = null, dim = null, DatabaseSync })`：`dbPath` 必填，缺省抛 `TypeError('SqliteVectorIndex requires dbPath')`；目录不存在自动递归创建。
- `upsert(id, { scope, kind, vector, updatedAt = Date.now() })`：`vector` 接受 `Float32Array` / 数组 / 可迭代数字，转 Float32 后以 BLOB 写入（`INSERT … ON CONFLICT(id) DO UPDATE`）；空向量或非有限值抛 `VECTOR_INVALID`；返回 `true`。
- `get(id)` → `Float32Array | null`；`getMany(ids)` → `Map<string, Float32Array>`（只含解析成功的 id）。
- `search(queryVector, { scope = null, scopes = null, limit = 50, includeGlobal = true, kinds = null, allowedIds = null } = {})` → `[{ id, score }]`，score 为余弦相似度（用向量自身范数归一，不假设已 L2 归一化），按 score 降序、同分按 id 升序。过滤语义：
  - `scopes` 为数组时是精确集合（`[]` 不放行任何记录，不追加 global）；
  - 否则 `scope` 非空：非 `global` scope 在 `includeGlobal=true` 时放行 `[scope, 'global']`，`includeGlobal=false` 只放行 `[scope]`；`scope='global'` 只放行 global；
  - 否则（无 scope/scopes）：默认不限；`includeGlobal=false` 时排除 `global`；
  - `kinds`、`allowedIds` 为精确集合（`[]` 不放行任何记录）；`allowedIds` 接受数组或 `Set`；
  - SQL 层先按 `dim = query.length`、scope、kind 过滤（scope/kind 走索引列），`allowedIds` 与 BLOB 长度校验在 JS 层。
- `delete(id)` → boolean；`count()`；`ids()`。
- `sync(records)`：镜像当前记录集合——删除不在 `records` 中的孤儿向量；对仍存在 id 仅在 scope/kind 变化时 `UPDATE`（不触碰 `vector`/`updatedAt`）；若记录对象自带 `vector`（重建路径）则先 upsert（维度不符/非法向量的记录跳过）；返回同步后的行数。`sync([])` 清空全部向量。
- `configure({ modelKey, dim })`：声明调用方（embedder）的身份/维度；空表时直接改写 meta，非空表且与已存 meta 不一致时把旧行标记为 stale（不改 meta，等重建 upsert 覆盖）。
- `reset({ modelKey, dim })`：事务内 `DELETE FROM vectors` 并写入新身份 meta，返回被删除的行数；用于调用方显式重建。
- `status()`：`{ engine: 'sqlite-blob-cosine', dbPath, closed, count, dim, modelKey, storedModelKey, storedDim, stale, staleReason, staleCount, dims, maxUpdatedAt }`。
- `close()`：幂等关闭。

### 2. 维度 / 模型一致性策略

1. **meta 记录身份**：`vector_meta.modelKey`（embedder 标识，取 `embedder.name`，如 `local-hash-ngram`、`neural:e5-small-int8`、`external:<model>`）与 `vector_meta.dim`（`embedder.dimensions`，自定义 embedder 可为空，由首个向量确定）。
2. **stale 判定**：表非空且（活动 `modelKey` 与已存 `modelKey` 不同，或活动 `dim` 与已存 `dim` 不同）→ `stale=true`。stale 期间 `get/getMany/search` 视旧向量不存在（返回 `null` / 空 Map / `[]`），绝不把旧模型/旧维度的向量拿去和当前 query 算相似度。同维度换模型（如 hash-384 → e5-small-384）也由 `modelKey` 捕获。
3. **自动重建**：stale 状态下第一次 `upsert`（其长度等于活动 `dim`，或活动 `dim` 未知）触发 `reset`：清空旧行、把 meta 改写为当前身份，再写入该向量作为重建种子；此后每条记录正常 upsert。`MemoryService.recall` 在一次召回内会对所有未命中的候选回退重算并回填，于是模型切换后的首次召回即完成重建；之后的召回全部命中磁盘向量。
4. **维度突变**：活动 `dim` 已知而 upsert 向量长度不符 → 抛 `VECTOR_DIM_MISMATCH`（含 `dim` / `expected`）。`MemoryService._indexUpsert` 捕获后调用 `reset({ modelKey, dim: vector.length })` 并以实际向量长度重试，随后回填的向量都以新维度写入。于是 embedder 实际输出维度变化（即使 `embedder.dimensions` 未更新或同名不同维）也能安全收敛。
5. **读路径安全跳过**：`search` 只查 `dim = query.length` 的行，并校验 `vector.byteLength === dim*4`；`get/getMany` 在活动 `dim` 已知时跳过 `dim` 不符或字节长度损坏的行。`MemoryService.recall` 另外要求持久向量长度 === query 向量长度，否则视为未命中走原 `_vector()` 重算路径并回填。
6. **空表采用**：构造时若调用方未给 `modelKey`/`dim`，沿用磁盘 meta（直接 `new SqliteVectorIndex({dbPath})` 重开即可读写旧向量）；空表则以调用方身份写入 meta。
7. **失败隔离**：`MemoryService` 对向量索引的 `configure/sync/get/getMany/upsert/delete/search` 全部 try/catch；向量缓存任何故障（含磁盘只读、表损坏）都退化为原来的内存 `_vectors` + embedder 重算路径，不破坏记忆读写。

### 3. `MemoryService` 集成（`src/memory/memory-service.js`）

- 构造新增可选 `vectorIndex`；若未传但 `index` 同时暴露 `upsert/get/search`（如把 FTS 与向量合并的复合索引）则自动复用；纯 FTS 的 `SqliteMemoryIndex` 不满足，原调用 `new MemoryService({ index })` 行为不变。
- 构造：`vectorIndex.configure({ modelKey, dim })` → `index.sync(records)` → `vectorIndex.sync(records)`。`_save()` 末尾追加 `_syncVectors()`（孤儿清理）。
- `remember()`：新记录近重复扫描使用 `_recordVector(r, vec.length)`，已索引记录直接读持久向量（不调 passage embedder），缺失/维度不符才走 `_vector()` 并回填；新记录入库前 `vectorIndex.upsert(record.id, { scope, kind, vector: vec, updatedAt })`（近重复/精确重复分支不产生新向量）。
- `recall()`：保持主线的 `allowedScopes` 语义（无 scope/scopes 时为 `null`）；筛选出 eligible 后一次 `getMany(eligible ids)` 批量取向量；仅未命中或长度 !== query 长度的记录回退 `_vector(passage)` 并 `upsert` 回填；评分公式、权重、`components` 字段不变。空 query 不再做无意义的 passage 嵌入（原实现会算而不用）。
- `forget()`：移除记录时 `vectorIndex.delete(id)`，`_save()`→`sync` 兜底；`consolidate()`：过期与被合并记录同时 `delete` 向量，相似度比较改用 `_recordVector`（优先磁盘向量）；`review()` 拒绝的记录删除其向量（批准保留，pending 向量在 remember 时已写入，但 `recall` 仍按 status 过滤，pending 不可见）。
- `_vector()` 与 `_vectors` 内存缓存原样保留；未配置向量索引时，除空 query 外行为与之前一致。

### 4. 证据

- `tests/sqlite-vector-index.test.js` **9/9** 通过：
  - (a) 写入 Float32 BLOB → close → 重开 → `get/getMany/search` 命中，余弦分数精确（1 / 0.6 / 0）；`status` 记录数与 dim/modelKey 正确；`reset` 清空并改 meta。
  - (a2) `sync` 只删孤儿、更新 scope/kind、保留已存向量；带 `vector` 的记录可重建种子；维度不符的种子被跳过；`sync([])` 清空。
  - (b) 真实 `MemoryService` + 计数包装的 `LocalHashEmbedding`：3 条 remember 共 3 次 passage 嵌入；关闭重开新 `MemoryService` 后 `recall` 只调用 1 次 query embedding、passage 调用 0 次，`components.vector` 与现场计算余弦逐位一致；重启后新 remember 仅嵌入新记录（1 次）；`index` 兼具向量方法时自动识别，FTS-only 索引不被误识别。
  - (b2) 无 `vectorIndex` 时走原路径；用空向量索引重开旧记录时回退重算并回填，第二次召回不再调用 passage embedder。
  - (c) scope / scopes / includeGlobal / kinds / allowedIds / limit 过滤与降序、空集合不放行均正确。
  - (d) forget（按 id、按 scope）、consolidate（过期 + 近重复合并）后向量行被清理，`search` 不再返回被删 id。
  - (e) query 维度不符直接跳过且不影响匹配维度；非法/维度不符 upsert 被拒绝；换模型/换维度重开标 stale、get/search 忽略旧行，首个 upsert 重建；同 dim 不同模型也可检测。
  - (e2) `MemoryService` 从 32 维切到 48 维：旧向量忽略、召回回退重算并重建为 48 维，分数为有效余弦；第三次同嵌入器打开则零 passage 调用直接命中。
  - (f) 无 `node:sqlite` 驱动时构造抛 `SQLITE_UNAVAILABLE`（消息含 `node:sqlite`/`DatabaseSync`，不创建文件）；缺 `dbPath` / 非法 `dim` 抛 `TypeError`；驱动打开失败抛 `VECTOR_INDEX_OPEN_FAILED`（保留 `cause`）。
- 相关回归（同一工作区）：`memory-service.test.js`、`memory-recall-regression.test.js`、`sqlite-memory-index.test.js`、`neural-embedding.test.js`、`dashboard-review.test.js`、`review-ui-wiring.test.js`、`default-tool-surface.test.js` 合计 **24/24** 通过；`node --check` 对新模块、`memory-service.js`、测试文件均通过。

## 后果

正面的：

- 重启/新实例不再重嵌已索引记录（passage 嵌入次数从 O(候选数) 降为 O(未索引数)），query embedding 仍每次召回 1 次（同一实例内按内容缓存）。
- 与 FTS 索引共享同一 `memory.sqlite`（WAL、事务、备份/删除同一文件）；`vectors` 表可随时清空重建，不承担权威数据。
- 模型/维度变化安全：旧向量被忽略并自动重建，不会出现跨模型/跨维度的错误相似度；索引故障自动退化到原内存路径。

负面的 / 局限：

- **不是 ANN**：`search` 每次全量扫描匹配 `dim` 的行、反序列化 BLOB 并在 JS 里做 O(n·d) 点积；没有 IVF/HNSW/量化。适合本地记忆规模（数百到数千条，d=384/128）；十万级记录需要替换为 sqlite-vec 或 ANN 实现（接口可保持）。
- 每次 `_save()`（remember/forget/consolidate/带结果的 recall）额外做一次 `vectors` 表的 id/scope/kind 比对（O(n) SQL 读，仅变化时写），与 FTS 的全量重建同量级；高召回频率场景可后续改为脏标记。
- 向量行以记录 id 为键，不校验 `content` 是否被外部改动：默认记录内容不可变（`remember`/`consolidate` 不改 content）。手工编辑 `records.json` 的内容后需 `forget + remember` 或 `reset` 后由召回重新回填。
- `modelKey` 基于 `embedder.name` 字符串（+ 声明的 `dimensions`）：同名但权重不同的外部模型需调用方用不同的 `name` 区分；未声明 `dimensions` 的自定义 embedder 只能靠向量长度与实际写入时的不匹配检测。
- 从磁盘读出的向量不回填内存 `_vectors`（内存缓存仍按内容键、上限 4096）；二者并存但不冲突。
- 多实例/多进程同时打开同一 SQLite 文件依赖 WAL + `busy_timeout` 串行化写；不做跨进程向量版本协商，重建以最后一次 upsert 触发的 reset 为准（与 FTS 索引互为派生缓存的定位一致；生产接线建议单实例持有）。
- 无 schema 迁移：新库自动建表；旧 `memory.sqlite` 首次打开自动追加 `vectors` 与 `vector_meta`；不修改 `src/index.js`（接线建议见交付说明）。

后续：`src/index.js` 构造 `SqliteVectorIndex({ dbPath: path.join(dataDir, 'memory', 'vectors.sqlite'), modelKey: memoryEmbedder.name ?? 'custom', dim: memoryEmbedder.dimensions ?? null })`（或与 FTS 共用同一个 `memory.sqlite` 路径），传入 `MemoryService({ ..., vectorIndex })`，并在 `ctx.effect` 中 `close()`；这样默认 neural-local 与 hash/external 配置都自动获得持久向量。

## 主线集成注记（2026-12-25 第二轮）

- `src/index.js` 已接线：导入并重新导出 `SqliteVectorIndex`；在 memory 启用时构造 `vectorIndex`（`<dataDir>/memory/vectors.sqlite`，`modelKey: memoryEmbedder?.name ?? 'custom'`，`dim: memoryEmbedder?.dimensions ?? null`）并传入 `MemoryService`，`ctx.effect` dispose 时 close。与 FTS 的 `memory.sqlite` 分文件避免双写者。
- 验证：`tests/sqlite-vector-index.test.js` 9/9、`tests/review-ui-wiring.test.js`、`tests/product-wiring.test.js`、`tests/plugin.test.js` 均通过；全量 327/327。
- 仍未做：ANN/sqlite-vec 扩展；大规模性能压测。
