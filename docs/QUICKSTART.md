# Quickstart

> English | [中文](QUICKSTART.zh.md)

When you finish, you have a Cairnline-enabled DSH profile, working durable-mission/memory/proposal tools, verified QEMU microVM and local embedding runtimes, and a `doctor` command that tells you exactly what is still missing.

## Requirements

- Node `>=24.22.3`
- DSH `0.3.x` (verified against `0.3.0-rc.2`; if `onboard` cannot find DSH it installs the pinned version)
- Git and network access for the first online install (offline machines: use the community bundle below)

## One-command install and enable

```powershell
git clone https://github.com/SpringEcho/cairnline.git
cd cairnline
npm run onboard
```

`npm run onboard` performs the complete setup for the default `web` profile:

1. checks Node (`>=24.22.3`) and installs npm dependencies (`onnxruntime-node`, `@huggingface/tokenizers`) if missing;
2. finds DSH or installs pinned `@deepseek-ai/dsh@0.3.0-rc.2` when missing;
3. initializes the profile and adds the local Cairnline bundle (`dsh plugin --profile web add .`);
4. provisions runtime assets into `$DSH_HOME/cairnline/runtime/` when missing:
   - QEMU microVM runtime (QEMU + Alpine minirootfs, SHA-256 pinned)
   - multilingual-e5-small INT8 ONNX embedding model
   - optional local TinyStories generation model
5. runs `doctor` and prints any missing requirement explicitly.

Non-default profile or partial provisioning:

```powershell
npm run onboard -- --profile work
npm run onboard -- --skip-qemu        # container isolation reports blocked until provisioned
npm run onboard -- --skip-embedding   # memory embedding reports EMBEDDING_MODEL_UNAVAILABLE
```

If Cairnline is installed as a package, the same commands are available as `cairnline onboard` / `cairnline doctor`.

## Check health

```powershell
npm run doctor
npm run doctor -- --json
```

`doctor` verifies: Node version, DSH installation, npm dependencies, profile, linked Cairnline bundle, QEMU runtime manifest/files, embedding model files and optional local model.

## Offline community bundle (Windows x64)

For offline / clean-machine installs, download `cairnline-community-<version>-win-x64.zip`, extract it and run from the extracted folder:

```powershell
powershell -ExecutionPolicy Bypass -File .\install.ps1 -Profile web
```

The installer runs `npm install -g cairnline-bundle-<version>.tgz` and `cairnline onboard --offline-bundle .\runtime-assets`; no network is needed for runtime assets because QEMU runtime, e5-small embedding model and optional local model are included in the bundle. Build the bundle locally with `npm run release:community`.

## First five minutes

After onboarding, the Cairnline tools are available in the profile:

- `cairnline_workflow` — mission create/plan/arm/start/claim/submit/evaluate/status
- `cairnline_memory` — remember/recall/forget/consolidate/review/status
- `cairnline_proposals` — failure → proposal review
- `cairnline_compact` — structured mission compaction digest
- `cairnline_dashboard` — dashboard state JSON
- `cairnline_isolation` — container isolation policy/status

### 1. Cross-session memory (fastest visible result)

In any DSH session:

```text
Remember in project memory: the release code is BLUE-42.
```

Then in a new session:

```text
Recall the release code from project memory.
```

### 2. Hand a multi-step task to a durable mission

Auto-Pilot defaults to `assist`: it detects long-task prompts locally (no extra model call), auto-generates an `analyze → implement → verify` plan and lists the mission id. Reply `确认执行` to arm/start it; ignore the notice to stay on the direct path. See [Auto-Pilot](#auto-pilot-l1) for configuration.

> One-line edits should stay single-pass; multi-file, verifiable, recoverable work is what deserves a mission.

### 3. Deterministic checks without an API key

```powershell
npm run check
npm test
npm run eval
```

## Defaults after onboarding

- data directory: `$DSH_HOME/cairnline/` (default `~/.dsh/cairnline`)
- QEMU runtime: `$DSH_HOME/cairnline/runtime/qemu-container`
- embedding model: `$DSH_HOME/cairnline/runtime/embedding-model/e5-small`
- local generation model: `$DSH_HOME/cairnline/runtime/local-model`
- default isolation: `mission.isolation.mode = container`; explicit blocked (`QEMU_RUNTIME_UNAVAILABLE` / `QEMU_BUNDLE_INVALID`) when runtime is absent/invalid, never a silent worktree fallback
- default local embedding: `memory.embedding.provider = neural-local`
- default preset: `lean`

Runtime paths can be overridden with `mission.isolation.runtimeDir`, `memory.embedding.runtimeDir`, `mission.localModel.runtimeDir`, or `CAIRNLINE_QEMU_RUNTIME_DIR` / `CAIRNLINE_EMBEDDING_MODEL_DIR` / `CAIRNLINE_LOCAL_MODEL_DIR`.

## Tool surface presets and provider routing

The default `preset` is `lean` to keep the resident tool surface small:

| preset | tools |
|---|---|
| `minimal` | core Cairnline tools only (`tool_search`, `tool_activate`, `budget`, `mission`, `workflow`) |
| `lean` (default) | core + `cairnline_memory` (resident, discoverable and callable) |
| `balanced` | core + `cairnline_memory` + `cairnline_compact` |
| `full` | all M4 tools (`memory`, `compact`, `proposals`, `dashboard`, `isolation`) |

Under `lean`, `cairnline_memory` is resident by default, so cross-session memory needs no extra configuration; set `preset: balanced` explicitly when you need `cairnline_compact`. In the real headless mock A/B (`evals/reports/ab-mock-after-overhead.md`), the `lean` default uses 25 resident tools / 5064 estimated schema tokens (vanilla 24 / 5318), 4 tools and 392 tokens fewer than the previously recorded 29 / 5456. Set `preset: full` in the `cairnline` config to expose every M4 tool.

Tiered model routing is **opt-in** (`modelRouting.enabled: false` by default) so Cairnline does not rewrite another provider's models; enable it with your own provider/tiers:

```yaml
- id: cairnline
  config:
    preset: full
    modelRouting:
      enabled: true
      provider: deepseek-official
      defaultTier: standard
      tiers:
        strong: { provider: deepseek-official, model: deepseek-v4-pro }
        standard: { provider: deepseek-official, model: deepseek-flash }
        cheap: { provider: deepseek-official, model: deepseek-flash }
```

## Auto-Pilot (L1)

Cairnline detects long multi-step prompts locally (no extra model call) and auto-creates a durable mission plan:

```yaml
autoPilot:
  mode: assist   # default: auto-create plan, ask once for confirmation ("确认执行")
  # mode: auto   # auto-arm/start immediately
  # mode: off    # disable auto-detection
  concurrency: 2
  maxSteps: 30
  provider: spawn
  worktree: true
  targetBranch: cairnline/autopilot
  repoDir: ''   # optional, defaults to DSH process cwd
```

In `assist` mode, the notice lists the generated `analyze → implement → verify` plan and mission id. Reply `确认执行` to arm/start it; ignore the notice to continue the direct path. `auto` mode arms/starts immediately. Once started, **L2 Auto-Pilot** asynchronously drives the DAG through DSH subagent workers plus an independent evaluator (concurrency/maxSteps above), records attempts/evaluations/retries/proposals and writes run telemetry to `$DSH_HOME/cairnline/autopilot/runs.jsonl`. If the DSH subagents service is unavailable, the runner logs `run.skipped` and leaves the mission for manual handling without blocking the conversation.

With `worktree: true` (default) and a git repository, every task attempt gets its own `cairnline/wt-*` branch/worktree; dependent tasks base on their parent task's commit, evaluators run in the worker worktree and must cite actual command/diff/hash evidence, and passed leaf branches are integrated through `MergeQueue` into `targetBranch` (`cairnline/autopilot` by default, leaving your checked-out branch untouched). Non-git workspaces log `worktree.disabled` and fall back to the shared cwd. Mission budget limits come from `autoPilot.maxTokensIn/maxTokensOut/maxCostMicros` and `maxAttempts`.

## Common states and what to do

| Symptom | Meaning / action |
|---|---|
| `QEMU_RUNTIME_UNAVAILABLE` / `QEMU_BUNDLE_INVALID` | Container isolation is explicitly blocked; run `npm run provision:qemu-runtime` or install the offline zip, then re-run `doctor` |
| `EMBEDDING_MODEL_UNAVAILABLE` | Local embedding model is missing; run `npm run provision:embedding-model` |
| No mission auto-created | Short/simple prompts intentionally stay single-pass; check Auto-Pilot is not `off`, or call `cairnline_workflow` manually |
| DSH subagents unavailable | Runner logs `run.skipped`, keeps the mission for manual handling and does not block the conversation |

More details: [README](../README.md), [real A/B evidence](STRONGER.en.md), [M3 acceptance](m3-acceptance.en.md), [M4 gates](m4-gates.en.md), [policy docs](policy.md).
