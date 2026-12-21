# ADR-0035：CliWorkerAdapter 非 DSH 外部 CLI worker（M3 第四片）

> [English](0035-cli-worker-adapter.en.md) | 中文

- 状态：Accepted；日期：2026-12-20；里程碑：M3 `0.3.0-alpha.0` 进行中

## 实现（`src/mission/cli-adapter.js`，自 `src/index.js` 导出）

- `new CliWorkerAdapter({id='cli-worker', command, args=[], cwd?, env?, timeoutMs=60000, inputEnv='CAIRNLINE_INPUT', permanentOnNonZero=false})`；缺少 command 抛 TypeError；`run(input)` 实现与 FunctionWorkerAdapter 相同的 `worker.run` 接口，可直接交给 `MissionDriver.runUntilIdle`/`runParallel`。
- 每次调用 spawn 一个外部进程（stdio pipe、windowsHide）：input JSON `{missionId,task,attempt,handoff}` 同时通过 stdin 写入和 `CAIRNLINE_INPUT` 环境变量传递；附加 `CAIRNLINE_WORKER_ID=id` 与自定义 env。
- stdout 解析：
  - 若为 JSON 对象且含 output/handoff/checkpoint 任一键 → 作为结果信封返回 `{output,handoff,checkpoint,raw:{stdout,stderr,exitCode}}`；
  - 否则 JSON 值或纯文本作为 `output`，空 stdout → `output:null`，handoff/checkpoint null。
- 失败：非零退出 reject `CLI_EXIT_NONZERO`（附 exitCode/signal/stderr，默认 classification='transient'；`permanentOnNonZero:true` 时为 permanent）；超时 `SIGKILL` 并 reject `CLI_TIMEOUT`（transient）；spawn 错误 classification='permanent'。配合 MissionDriver 的 retryable/permanent 语义与 epoch 重试。

## 证据

- `tests/cli-adapter.test.js` 4/4：JSON 信封传递 task/attempt/handoff/env 与 output/handoff/checkpoint；纯文本/空输出；非零退出 transient/permanent 可配 + 缺 command 拒绝；超时杀掉挂起进程（~93ms）并报 CLI_TIMEOUT。
- `evals/suites/m3-cli-adapter.mjs` → `evals/reports/m3-cli-adapter.{json,md}` 4/4；全仓库测试 121/121。

## 未实现

- ACP/HTTP/容器 worker adapter、凭据代理/审批透传/能力声明与跨 Attempt 连续性；CLI 参数输入投递（当前 env+stdin）；stderr 大输出上限/流式进度；容器后端（M3 必选）、本地小模型嵌入 + 外部 API、多进程队列/任务板锁。
