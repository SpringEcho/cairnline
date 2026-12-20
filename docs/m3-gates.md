# M3 进度与验收（0.3.0-beta 目标）

- M2 已于 `0.2.0-alpha.0` 按声明范围收口，见 [m2-acceptance.md](m2-acceptance.md)。
- M3 开发版本：`0.3.0-alpha.0`（`0.3.0-beta` 仅在 DESIGN §14 M3 退出标准全部满足后发布）。

## DESIGN §14 M3 目标 / 退出标准

- 目标：持久工作流、任务板租约与围栏、Handoff、worktree 工人隔离、合并队列、冲突任务、**容器后端（必选，强隔离随安装目录自包含交付）**、本地小模型嵌入 + 外部 API、首批非 DSH worker 适配器。
- 退出标准：并行修复夹具通过（N 工人独立工作区、冲突可解、过期工人被拒）；重启续跑成功；容器后端在无全局 Docker 的干净机器上随包可用，不可用时明确阻塞。

## 已完成切片

### 第一片：并行 DAG MissionDriver（ADR-0032）

- `MissionDriver.runParallel(missionId,{worker,evaluator,concurrency=4,maxSteps=200})`：有界并发 pipeline，复用 runtime 依赖门控（deps→ready）、claim/submit/evaluate 权威流程与 epoch/租约围栏；支持按任务独立 sessionId、可重试错误换 epoch 重试、单 pipeline 错误隔离、maxSteps 上限；返回 maxConcurrent/trace/错误计数。
- 证据：`tests/parallel-driver.test.js` 4/4；`evals/suites/m3-parallel-driver.mjs` 4/4 → `evals/reports/m3-parallel-driver.{json,md}`；全仓库测试 110/110。
- 未实现：worker 独立工作区（worktree/容器）、合并队列/冲突任务、跨进程调度锁、本地小模型、非 DSH adapter、容器后端随包交付。

## 仍待完成（M3 收口前）

- worktree/容器工作区隔离接入并行 worker 与合并队列/冲突解决任务；
- 持久任务板跨进程租约/围栏、多 Host 调度与单写者锁；
- 容器后端自包含交付与无全局 Docker 干净机器验证（不可用时明确 blocked）；
- 本地小模型嵌入 + 外部 API；ACP/CLI/容器首批 worker adapter；
- 并行修复夹具（N 工人独立工作区、冲突可解、过期工人被拒）+ 重启续跑端到端验收。
