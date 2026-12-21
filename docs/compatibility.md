# Compatibility

> **模型自述（外部不信任）**：本页的状态、验收与“已完成/PASS”结论是我（模型）的第一人称自述，不是独立外部审计结论。外部读者不应直接信任这些自述；请以 git 提交、CI 运行日志、可复现命令及原始报告为准。

Cairnline is a downstream DSH bundle. This page records which DSH versions and platforms have been verified for each Cairnline release.

## DSH compatibility matrix

| Cairnline | DSH | Status | Notes |
|---|---|---|---|
| M0 (docs only) | `@deepseek-ai/dsh` 0.3.0-rc.2 | Baseline for design | No runtime code; defects and seams referenced in DESIGN.md are those of this version |
| M1 `0.1.0-alpha.0` | `@deepseek-ai/dsh` 0.3.0-rc.2 | Verified locally | Isolated headless profile boot + loopback mock-LLM run; plugin applied from local directory, ledger written, progressive tool restriction visible in request header. CI smoke workflow pending. |
| M1.1 `0.1.1-alpha.0` | `@deepseek-ai/dsh` 0.3.0-rc.2 | Verified locally | Live web profile after incident repair: fail-open deny-list, session-total + aux-child rollup, manual budget-admin recovery. CI verification tracked in GitHub Actions after push. |
| M2 `0.2.0-alpha.0` | `@deepseek-ai/dsh` 0.3.0-rc.2 | Verified locally | Real DSH headless host strong-kill recovery smoke with local bundle + deterministic loopback provider (`scripts/m2-recovery-smoke.mjs`, PASS 9/9); full suite 106/106. |
| M3 `0.3.0-beta` | `@deepseek-ai/dsh` 0.3.0-rc.2 | Conditionally closed | QEMU microVM container backend/real smoke, offline installer/clean-room (same host), 4-worker container parallel repair PASS 8/8, restart PASS 10/10, neural local model, conflict/HITL, instance lock; second physical clean machine deferred. See [m3-acceptance.md](m3-acceptance.md). |
| M4 `0.4.0-alpha.0` | `@deepseek-ai/dsh` 0.3.0-rc.2 (dev) | In progress | MemoryService + multilingual-e5-small INT8 ONNX + SQLite FTS5, proposals, regression gate, TieredModelRouter, memcore bridge, real DeepSeek chat + Bailian embedding smoke, memory/proposal tools. |

Policy: during the DSH rc period each Cairnline release pins exact verified versions; ranges widen only after CI verification. Missing seam or version mismatch at startup is reported explicitly (degrade or refuse to load) rather than failing at runtime.

## Platform support

| Platform | M1 target | M3/M4 target | Notes |
|---|---|---|---|
| Windows (x64) | First-class | First-class | Developer primary environment. QEMU microVM container backend (TCG, no Docker/WSL/admin) provisioned via release zip/offline installer; e5-small ONNX and onnxruntime-node tested here. DSH sandbox partial; container is default isolation. |
| Linux (x64, glibc) | CI target | First-class | Container backend uses platform virtualization primitives available on the host |
| macOS (arm64/x64) | Best effort | Supported if isolation primitives available | Reported in release notes per version |

## What "verified" means

- CI smoke: install the pinned DSH, load the Cairnline bundle into a throwaway profile, run the minimal mission fixture.
- Compatibility is verified against the seams Cairnline uses: tool pipeline hooks, agent lifecycle events, compaction backend, token meter provider, subagent provider, approval, sandbox, client slots.
- No in-place modification of installed DSH files is performed or required.

## Known upstream constraints we design around

- DSH compaction cannot shrink system prompt / tool schemas / prefixes; our context compiler budgets them explicitly.
- DSH `TokenMeter` uses a fixed 4-chars-per-token heuristic; we register precise tokenizer providers per route.
- DSH jobs are process-local; Cairnline uses its own durable event log and leases.
- DSH approval is one-shot and carries no tool arguments; Cairnline's policy layer adds scoped, revocable grants.
- DSH sandbox is file-write only and Windows enforcement is partial; Cairnline adds policy guards (network, credentials) and the container backend from M3.
