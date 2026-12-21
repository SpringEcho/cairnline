# ADR-0036：容器后端能力探测与显式 blocked 语义（M3 第五片）

> [English](0036-container-backend-probe.en.md) | 中文

- 状态：Accepted；日期：2026-12-20；里程碑：M3 `0.3.0-alpha.0` 进行中

## 背景

DESIGN §14 要求 M3 的容器后端随安装目录自包含交付；不可用时明确 blocked，不静默降级。本片先落地“能力探测 + 结构化 blocked”契约，作为后续自包含容器运行时的前置接口；尚未实现运行时打包与容器执行。

## 实现（`src/mission/container.js`，自 `src/index.js` 导出）

- `CONTAINER_BLOCKED_CODE = 'CONTAINER_RUNTIME_UNAVAILABLE'`。
- `probeContainerRuntime({runner=spawnSync, candidates=['docker','podman'], env?, timeoutMs?})`：对候选命令（校验安全字符）执行 `<cmd> --version`；首个 status=0 且 stdout 非空者返回 `{available:true,runtime,version,checked,code:null,blocked:false}`；否则 `{available:false,runtime:null,version:null,checked,code:CONTAINER_BLOCKED_CODE,blocked:true,reason:'no container runtime executable found; refusing silent in-place fallback'}`。runner 抛错/返回错误码记录到 checked，不抛出。
- `ContainerBackend({candidates?, runner?, env?, image?, required?, timeoutMs?})`：`status()` 首次探测并缓存（含 image/required 与 blocked/code/reason）；`requireOrBlock()` 在不可用时抛结构化错误（code=CONTAINER_RUNTIME_UNAVAILABLE、blocked=true、status），可用时返回状态。绝不静默降级为 in-place。

## 证据

- `tests/container-backend.test.js` 4/4：docker 失败后选 podman 并记录顺序；全不可用返回 blocked code/reason/checked；requireOrBlock 抛结构化错误含 image/required；可用状态缓存（runner 只调一次）与抛错 runner 变成 blocked（checked error=EACCES）。
- `evals/suites/m3-container-backend.mjs` → `evals/reports/m3-container-backend.{json,md}` 4/4；全仓库测试 125/125。

## 未实现（M3 退出标准仍缺）

- **自包含容器运行时/镜像模板随安装目录交付**（当前仅探测宿主 docker/podman，不是自包含交付）；
- 容器内实际 worker 执行、挂载/网络/只读根/资源限制、容器 adapter、无全局 Docker 干净机器验收；
- 未接 MissionDriver/plugin 的调度阻塞路径（由调用方调用 requireOrBlock）；冲突任务/HITL、多进程锁、本地小模型/外部 API 仍待做。
