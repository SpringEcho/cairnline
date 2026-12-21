# ADR-0052：容器 worker adapter + 严格 blocked 执行路径（M3 第二十片）

> [English](0052-container-worker-adapter.en.md) | 中文

- 状态：Accepted（适配器实现；自包含运行时交付仍是 M3 硬阻塞）；日期：2026-12-20；里程碑：M3 `0.3.0-alpha.0`

## 实现（`src/mission/container-worker.js`，自 `src/index.js` 导出）

- `ContainerWorkerAdapter({backend, image, runtime?, network='none', readOnlyRoot=true, memoryMb?, cpus?, pidsLimit?, tmpfs?, mounts?, extraArgs?, timeoutMs=60000, permanentOnNonZero=false, spawnImpl?})`；缺少 backend/image 抛 TypeError。
- `run(input)`：
  1. 必须先调用 `backend.requireOrBlock()`；无可用容器运行时立即抛结构化 `CONTAINER_RUNTIME_UNAVAILABLE`，**不 spawn、不静默 in-place 降级**；
  2. `buildArgs` 生成 hardened 运行参数：`run --rm -i --network none --read-only --memory <m> --cpus <n> --pids-limit <n> --security-opt no-new-privileges --tmpfs /tmp --volume <worktree>:/workspace --workdir /workspace ... <image>`；`input.worktreePath` 自动挂载到 `/workspace`；
  3. attempt 输入 JSON 经 stdin 传递（`{missionId,task,attempt,handoff}`）；
  4. stdout 解析 JSON 信封（output/handoff/checkpoint）或纯文本/空；非零退出 `CONTAINER_EXIT_NONZERO`（默认 transient，可配 permanent），超时 SIGKILL `CONTAINER_TIMEOUT`（transient），spawn 错误 permanent；返回含 raw `{stdout,stderr,exitCode,runtime,args}`。
- 证据：`tests/container-worker.test.js` 4/4（args/stdin/JSON envelope；blocked 不 spawn；non-zero/plain；timeout SIGKILL）；全仓库测试 161/161。

## 当前机器实测阻塞（必须如实记录）

- 当前验证环境 `docker` / `podman` / `nerdctl` / `buildah` 均不存在；`wsl` 存在但未安装 Linux 发行版；DSH 安装目录没有可复用容器运行时。
- 因此在当前验证环境用真实 `ContainerBackend` 调用 `ContainerWorkerAdapter.run` 会在 `requireOrBlock()` 抛 `CONTAINER_RUNTIME_UNAVAILABLE`（这是预期 blocked 行为）；没有实际容器执行证据。
- 要达到 M3 退出标准“运行时/镜像模板随安装目录自包含交付、无全局 Docker 干净机器可用”，仍需提供可合法再分发的便携容器运行时/VM 资产与镜像打包；仅靠代码无法在无 runtime 的 Windows 主机上变出容器隔离。当前 adapter 是该打包资产到位后的真实执行路径。

## 未实现

- 自包含运行时/镜像模板随包交付、无全局 Docker 干净机器验收、真实容器内 worker 端到端运行证据；内置容器运行时引导/校验清单；完整并行修复的容器版验收；本地小模型随包嵌入、HITL 真实驱动等。
