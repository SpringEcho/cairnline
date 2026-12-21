# ADR-0061：本地小模型运行时适配 + 真实 CPU 推理（M3 本地模型）

> [English](0061-local-small-model-runtime.en.md) | 中文

- 状态：Accepted；日期：2026-12-20；里程碑：M3 `0.3.0-alpha.0`

## 实现

- `src/mission/local-model.js`：`LlamaCliModelAdapter`
  - 运行目录默认 `<runtime-dir>/local-model`（可 `CAIRNLINE_LOCAL_MODEL_DIR`/options 覆盖）；
  - `status()`：检查 `llama/llama-cli.exe` + `stories260K.gguf`；缺失返回 `LOCAL_MODEL_UNAVAILABLE` blocked；
  - `chat(messages,{maxTokens,temp,seed,timeoutMs})`：异步包装 `spawnSync` 调用 llama.cpp b13547 CPU 二进制，`--log-disable --no-display-prompt --single-turn`，解析 `> prompt` 与 `[ Prompt:` 之间生成文本；超时 `LOCAL_MODEL_TIMEOUT`、失败 `LOCAL_MODEL_FAILED`、空输出 `LOCAL_MODEL_EMPTY`；可注入 `spawnImpl` 单测。
  - 导出 `LlamaCliModelAdapter`、`LOCAL_MODEL_BLOCKED_CODE`。
- `scripts/provision-local-model.mjs`：固定 SHA-256 下载 llama.cpp b13547 Win CPU zip（`7329563060509840fcfcb8ff527b4f2e446464c8cdc309c338343000444ec77a`）与 TinyStories-260K GGUF（`270cba1bd5109f42d03350f60406024560464db173c0e387d91f0426d3bd256d`），解压到运行目录并写 manifest；资产不提交 git。
- `scripts/m3-local-model-smoke.mjs`：真实推理 `Once upon a time` 24 tokens，输出 `"Here?" Asked Jack.\nThey ran arou`，两次 greedy 一致，**PASS 5/5 checks**：localRuntimeAvailable、realInferenceProducedText、deterministicGreedyOutput、modelAndRuntimeReported、noApiKeyRequired；报告 `evals/reports/m3-local-model.{json,md}`；单测 `tests/local-model.test.js` 3/3。

## 范围

- TinyStories-260K 是真实可运行的 GGUF 小模型，用于离线推理 smoke；不是指令跟随助手模型，不能替代真实任务规划/冲突修复 LLM。
- 真实外部 API 未调用（无 API key 配置）；`ModelRouter`/`HttpModelAdapter` 的 OpenAI 兼容路径已有本地 HTTP 测试。
- 运行时资产由 provisioning 下载到当前验证环境运行目录，不随 git 提交；发布打包/干净机器验收仍待做。
- 仍未完成：conflict mission 真实 driver 完成回写 + HITL 自动通知、通用任务板/账本跨进程实例锁/租约、另一台干净机器从 release zip 安装验收、M3 重启综合验收、`0.3.0-beta` 发布。
