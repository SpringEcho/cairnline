# Quickstart

> [English](QUICKSTART.md) | [中文](QUICKSTART.zh.md)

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

## Offline community bundle (Windows x64)

For offline / clean-machine installs, download `cairnline-community-<version>-win-x64.zip`, extract it and run from the extracted folder:

```powershell
powershell -ExecutionPolicy Bypass -File .\install.ps1 -Profile web
```

The installer runs `npm install -g cairnline-bundle-<version>.tgz` and `cairnline onboard --offline-bundle .\runtime-assets`; no network is needed for runtime assets because QEMU runtime, e5-small embedding model and optional local model are included in the bundle. Build the bundle locally with `npm run release:community`.

## Check health

```powershell
npm run doctor
npm run doctor -- --json
```

`doctor` verifies: Node version, DSH installation, npm dependencies, profile, linked Cairnline bundle, QEMU runtime manifest/files, embedding model files and optional local model.

## First run

After onboarding, the Cairnline tools are available in the profile:

- `cairnline_workflow` — mission create/plan/arm/start/claim/submit/evaluate/status
- `cairnline_memory` — remember/recall/forget/consolidate/review/status
- `cairnline_proposals` — failure → proposal review
- `cairnline_compact` — structured mission compaction digest
- `cairnline_dashboard` — dashboard state JSON
- `cairnline_isolation` — container isolation policy/status

Example memory session:

```text
Remember in project memory: the release code is BLUE-42.
```

Then in a new session:

```text
Recall the release code from project memory.
```

## Defaults after onboarding

- data directory: `$DSH_HOME/cairnline/` (default `~/.dsh/cairnline`)
- QEMU runtime: `$DSH_HOME/cairnline/runtime/qemu-container`
- embedding model: `$DSH_HOME/cairnline/runtime/embedding-model/e5-small`
- local generation model: `$DSH_HOME/cairnline/runtime/local-model`
- default isolation: `mission.isolation.mode = container`, explicit blocked when runtime is absent/invalid
- default local embedding: `memory.embedding.provider = neural-local`

See [README](../README.md), [m3-acceptance.md](m3-acceptance.md), [m4-gates.md](m4-gates.md) and [m4 benchmark stage-3](adr/0081-benchmark-stage3-gate-baseline.md) for details.

## Tool surface presets and provider routing

The default `preset` is `lean` to keep the resident tool surface small:

| preset | tools |
|---|---|
| `minimal` | core Cairnline tools only (`tool_search`, `tool_activate`, `budget`, `mission`, `workflow`) |
| `lean` (default) | core + `cairnline_memory` (resident, discoverable and callable) |
| `balanced` | core + `cairnline_memory` + `cairnline_compact` |
| `full` | all M4 tools (`memory`, `compact`, `proposals`, `dashboard`, `isolation`) |

Under `lean`, `cairnline_memory` is resident by default, so cross-session memory needs no extra configuration; set `preset: balanced` explicitly when you need `cairnline_compact`. In the real headless mock A/B (`evals/reports/ab-mock-after-overhead.md`), the `lean` default uses 25 resident tools / 5064 estimated schema tokens (vanilla 24 / 5318), 4 tools and 392 tokens fewer than the previously recorded 29 / 5456. Set `preset: full` in the `cairnline` config to expose every M4 tool. Tiered model routing is **opt-in** (`modelRouting.enabled: false` by default) so Cairnline does not rewrite another provider's models; enable it with your own provider/tiers:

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

Cairnline now detects long multi-step prompts locally (no extra model call) and auto-creates a durable mission plan:

```yaml
autoPilot:
  mode: assist   # default: auto-create plan, ask once for "确认执行"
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
