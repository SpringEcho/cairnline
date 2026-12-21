# ADR-0034：MergeQueue 持久化 + 并行 Driver 自动入队（M3 第三片）

> [English](0034-durable-merge-queue-auto-wiring.en.md) | 中文

- 状态：Accepted；日期：2026-12-20；里程碑：M3 `0.3.0-alpha.0` 进行中

## 实现

- `MergeQueue({..., queueFile?})`：`queueFile` 时每次 enqueue/合并/冲突/错误后原子写 `{version:1,targetBranch,queue,integrated,history}`（tmp+rename）；构造时若文件存在则恢复 queue/integrated/history；损坏文件按空队列处理（integration 分支仍为权威）。重启后 pending/队首冲突项继续处理。
- `MissionDriver.runParallel` 新增选项 `mergeQueue` 与 `resolveMergeConflict`：worker 评估 pass 且 `output.branch` 或 `output.commit` 存在时收集候选；所有在飞 pipeline 收尾后按完成顺序入队并 `drain({resolve: resolveMergeConflict})`；返回新增 `mergeResults` 与 `mergePending`（冲突未解时 pending>0、结果为 conflict）。冲突不使 `runParallel` reject，mission 任务状态仍由评估决定；后续由 resolver/人工处理队首冲突。
- 证据：`tests/merge-persistence.test.js` 3/3；`evals/suites/m3-merge-persistence.mjs` 3/3 → `evals/reports/m3-merge-persistence.{json,md}`；全仓库测试 117/117。覆盖：队列/已集成/历史跨重启恢复；冲突项队首持久化并在重启后由 resolver 完成；两个并行 worker 的 pass 分支自动入队并集成到 `cairnline/integration`，主工作区不变。

## 未实现

- 冲突任务自动编排/HITL 升级、失败/错误项的自动重试策略；
- 多进程并发访问同一 queueFile 的单写者锁/文件锁与队列项幂等去重；
- 容器后端（M3 必选）、本地小模型/外部 API、非 DSH adapter、跨进程任务板租约锁。
