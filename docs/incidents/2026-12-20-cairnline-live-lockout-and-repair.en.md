> [中文](2026-12-20-cairnline-live-lockout-and-repair.md) | English

# Incident and Fix Record: Cairnline M1 Self-Lock in live web profile (2026-12-20)

> Standalone incident log, not merged into CHANGELOG. All times are in the current verification environment timezone (Asia/Shanghai, UTC+8).
> Affected sessions: `session-916cc06c-4fd7-40c6-8b70-7fd91acb5a88` (old long session), `session-62a8c583-1d99-4886-b4e4-c84a8c85962c` (fix session).

## 1. Conclusion

After enabling `@cairnline/bundle@0.1.0-alpha.0`, the old long session was hit consecutively within the same turn by two layers of default behavior:

1. **Tool surface cut down to 4**: After hot reload, `request/header.tools` went from 115 to four: `cairnline_budget`, `cairnline_tool_search`, `cairnline_tool_activate`, `cua_run_code`; the next step calling `pwsh` directly returned `unknown tool "pwsh"`.
2. **Budget locked out**: After enabling, just 7 main conversations + 9 auto-reviews consumed 4,873,410 of the default 5,000,000 `tokensIn`; the 8th request's reservation of 470,432 was denied, and from then on not even user messages could reach the model in that session. The tools budget gate also rejects tool calls, blocking any self-rescue path.

There was no model reasoning infinite loop, and no ledger miscalculation: estimates 455,321→469,644, actual settlements 476,141→491,260, matching entry by entry. The root cause is **default budget scope/thresholds not suited to a reloaded long session + lack of a recovery channel**, and **progressive disclosure constructing the allow-list from an incomplete catalog during hot reload**.

## 2. Incident Timeline (2026-12-20)

| Time | Event | Evidence |
|---|---|---|
| 00:02:39 | turn 7 starts: user asks to enable Cairnline, restart dsh, and set up scheduled restarts | Session log `turn/start {turn:7}` |
| 00:06:02–00:06:15 | step 14 runs `dsh plugin --profile web add <repo>` via local proxy, exit 0; @cairnline/bundle enters live web profile | `tool/result` step 14: `done in 4.3s`, dependencies/bundles include cairnline |
| 00:06:15.952 | The same running PID 21408 hot-loads Cairnline; ledger opens a new account for session 916 (5M/1M/50M micros/5000) | `account.opened`; process start time still 12-19 16:12:03 |
| 00:06:17 | New `request/header` has only 4 tools (115 before hot reload) | Two request/header entries in session.v4.jsonl.zstd |
| 00:06:17 | step 15 calls `pwsh` to verify config, fails: `Error: unknown tool "pwsh"` | `tool/result` step 15 |
| 00:06:17–00:07:26 | Survives only via `cua_run_code` Node: reads docs, writes `scripts/restart-dsh.ps1`, does syntax check/DryRun | steps 16–22; 7 conversation + 9 auto-review settlements |
| 00:07:30 | step 23 main conversation reservation of 470,432 denied; turn 7 ends with error | `budget.reserve_denied`; `turn/end turn:7 error` |
| 00:07:54 | User sends a screenshot in the same session asking "what is going on"; reservation of 470,528 denied again, model does not run | `turn:8`, second `budget.reserve_denied` |
| 00:09:08 | User opens another session (this fix session) 62a8c583; new account starts from zero | `account.opened 62a8c583` |
| From 00:13:51 | Fix session gets `danger-full-access` / approval never; forensics finds **no real restart or scheduled task registration ever happened** | system-reminder in this session; audit of all tool calls in turn 7 |
| 00:16:39 | Fixer writes temporary safety override: live profile patch sets `context.progressiveTools=false`, `budget.enabled=false` | `profiles/web/cordis.patch.yml` mtime 16:16:39Z (local 00:16:39) |
| 00:17–00:18 | User removes `@cairnline/bundle` from live `package.json`'s `dsh.profile.bundles`, plugin unloaded; fix session stops at settled 4,188,798, not blocked | PID still 21408; bundles lack cairnline; dependency still present; `cairnline_budget` no longer available |
| 00:18–00:19 | Offline fix: backup snapshot; code changes; run tests; `budget-admin.mjs` appends limit adjustments for both accounts | See next section; ledger event `budget.limit_changed` |
| 00:19:02 / 00:19:39 | Hardened `restart-dsh.ps1` passes byte check, DryRun exit 0, correctly identifies PID 21408 | `$DSH_HOME/cairnline/logs/restart.log` |
| 00:20:16 | Harmless probe scheduled task `Cairnline-Repair-Probe-*` triggered by Task Scheduler as `<operator>`, LastTaskResult=0, then unregistered | `$DSH_HOME/state/20261220-cairnline-repair/task-probe/result.txt` |
| Around 00:19:47 | Bundle added back to live profile under emergency override protection; after hot reload `cairnline_budget` callable again and reads new limit 100,000,000 | Tool result in this session; PID unchanged |

## 3. Ledger Evidence (old session 916cc06c)

| Purpose | Calls | Settled tokensIn | Settled tokensOut |
|---|---:|---:|---:|
| conversation | 7 | 3,367,137 | 13,143 |
| auto-review | 9 | 1,506,273 | 1,241 |
| Total / limit | 16 | **4,873,410 / 5,000,000 (97.5%)** | 14,384 / 1,000,000 |

- Request 1 (denied): `4,873,410 + 470,432 = 5,343,842 > 5,000,000`, remaining 126,590; request 2 (user screenshot): `+470,528` likewise denied.
- The 7 main calls estimated input 455,321–469,644, actual 476,141–491,260; auto-review reserved about 148,793–151,776, actual 166,183–170,287.
- DSH status bar `64.5M tok / 7 轮 188 步` is the session cumulative display (including history before enabling), not the Cairnline ledger (which opens at 0 only when enabled).
- auto-review is `@deepseek-ai/dsh-experimental-auto-review`: the old session's permission preset was `auto`, which runs an extra review with the current model before every tool call, no caching, no truncation; the old implementation recorded it in the same account as the main conversation, taking 30.9%.

## 4. Root Causes

### R1 Progressive disclosure allow-list taken from incomplete catalog (P0)

The old `DshToolExposure.attach()` built `active` from the host layer's `this.ctx.tools.getAll()`, then called `agent.ctx.tools.restrict({ allow })`. At live hot reload time the host layer snapshot contained only Cairnline's own tools; DSH built-in tools are agent-scoped and registered later, so the allow-list hid all unseen inherited tools. The search catalog was likewise incomplete, so `pwsh/read/write` could not be searched back. The old unit test's FakeCtx pre-registered all tools on the host, missing the hot reload timing.

### R2 Budget defaults mismatch heavy sessions, and no way out once capped (P0)

- Input tokens are resent in full every step; this session's main calls are about 480k each, plus auto-review about 170k each; 5M only covers about 7 steps, not 188.
- Account limits are fixed at `account.opened`; raising config defaults does not retroactively apply to existing accounts. The old implementation had no reset/adjust-limit tool or CLI.
- `tools/pre-execute` also rejects tools when `hardExceeded`, so the model cannot inspect the ledger, compress, or repair.
- The default price table is empty, `costMicros` is always 0, and only the token bucket actually throttles (not the cause of this lockout, but an ineffective budget dimension).

### R3 The old "restart + scheduled restart" never executed (P1)

turn 7 only wrote `restart-dsh.ps1` and validated it in the last two steps; it never called taskkill/Start-Process/schtasks to register a real task; `$DSH_HOME/cairnline/logs/restart.log` does not exist. DryRun reported `Cannot bind argument to parameter 'Path' because it is null`: the PTC/cua subprocess did not inherit `USERPROFILE`, so the script's `Join-Path $env:USERPROFILE ...` got null. PID 21408 has not restarted since 12-19 16:12:03, further confirming no real restart occurred.

## 5. Fixes (repo `<repo>`, not committed to git)

| File | Change |
|---|---|
| `src/runtime/dsh-tool-exposure.js` | Rewritten as fail-open **deny-list**; catalog = **cumulative union** of host view ∪ agent.ctx view (monotonically increasing, preventing catalog jitter from its own restriction); listens to `tools/change` to refresh, late-registered tools are hidden only once observed; after activate only recomputes deny; errors are only logged, not thrown to break the host |
| `src/config.js` | Default tokensIn 100,000,000 / tokensOut 2,000,000; added `budget.auxiliaryPurposes:['*']`, `budget.auxiliaryLimit` (defaults to defaultLimit, can be tuned down separately); `cua_run_code` added to DEFAULT_CORE_TOOLS; version 0.1.1-alpha.0 |

| `src/index.js` | purpose routing: non-conversation goes to `<session>:aux` independent account and opens an account according to auxiliaryLimit; `cairnline_budget` simultaneously displays existing aux accounts and recovery hints; error messages include account and `scripts/budget-admin.mjs` guidance; **remove budget rejection from tools/pre-execute** (budget is only enforced at the actual spending llm/stream execution); retain policy/approval logic |
| `scripts/budget-admin.mjs` | New manual recovery CLI: `list` / `status` / `raise` (--session or --account, supports --aux, --tokens-in/out, --tool-calls, --cost-micros, --reason); only appends `budget.limit_changed`, does not erase audit; requires unloading Cairnline/stopping DSH before reload |
| `scripts/restart-dsh.ps1` | Pure ASCII+CRLF; multi-level fallback for USERPROFILE/APPDATA/DSH_HOME; writes logs including exception stack; new `-RemoveProfileOverrideMarker` removes emergency override only after a real restart kills the old process and before starting the new process; DryRun changes no state |
| `scripts/register-scheduled-restart.ps1` | New: registers a one-time Scheduled Task as the current interactive user to execute restart-dsh.ps1, task self-deletes |
| `tests/plugin.test.js` | Updated to deny-list assertions; added 3 regression cases: hot-reload incomplete directory fail-open + tools/change refresh, agent-scoped directory merge, aux separate accounting does not consume main budget; original cap case expanded to verify tools/pre-execute still allows after budget exhaustion |
| `CHANGELOG.md` / `docs/DETAIL.md` | Record new defaults, auxiliary accounts, recovery CLI, progressive disclosure invariants |

Rolled back the two timestamp-only reports generated by `scripts/eval.mjs` to avoid mixing timing noise into the fix diff.

## 6. Offline Repair Actions and Backups

Snapshot id: `20261220-cairnline-repair` → `%DSH_HOME%\state\20261220-cairnline-repair\`

- `files/`: live web profile's package.json, cordis.patch.yml, pnpm-lock.yaml, pnpm-workspace.yaml (original SHA256 in manifest.json).
- `ledger/`: events.jsonl and ledger.sqlite copied before appending limits (25c32519bbb1… / 89a2318c7645…).
- `restart-dsh.ps1.before`: old draft.
- At modification time the plugin had already been removed from bundles by the user, so the ledger had no concurrent writers; SQLite is a derived projection, replayed from the JSONL source of truth on restart.

Audit events appended with the fixed CLI (reason/actor=operator):

| Account | tokensIn/tokensOut limit before adjustment | After adjustment | Settled at adjustment time |
|---|---|---|---|
| session:session-916cc06c-… | 5,000,000 / 1,000,000 | 100,000,000 / 2,000,000 | 4,873,410 / 14,384 |
| session:session-62a8c583-… | 5,000,000 / 1,000,000 | 100,000,000 / 2,000,000 | 4,188,798 / 68,925 |

The old 916 account's pressure dropped from 97.5% to 4.9%, and the repair session's from 83.8% to 4.2%. Auxiliary accounts such as `916:aux` are automatically opened by the new code on first call (same 100M envelope, can be lowered separately later).

## 7. Verification Record (as of before restart)

- `node scripts/check.mjs`: exit 0, 24 JS modules/manifests passed.
- `node --test` (Node v26.15.0): **35 tests / 35 pass / 0 fail** (original 32 + 3 regression).
- `node scripts/eval.mjs`: 11/11 fixtures PASS (then restored the timestamp-only report files).
- `check-windows-script.ps1`: `restart-dsh.ps1`, `register-scheduled-restart.ps1` both pure ASCII, all CRLF, PowerShell syntax parse passed.
- `restart-dsh.ps1 -DryRun -RestartOnlyIfRunning`: exit 0, log proves it correctly discovers dsh web PID 21408, and patch unchanged under DryRun.
- Task Scheduler probe: register → run after 8 seconds → marker written → LastTaskResult=0 → unregister, all passed.
- Fixed CLI actual run: list/status/raise all exit 0, limits persisted after ledger replay. During this, two CLI defects were fixed (cua/PTC default data directory fallback to os.homedir when no USERPROFILE; kebab-case option reading error), both corrected in the final version and tested.
- After remounting the bundle under the emergency override, hot reload succeeded and `cairnline_budget` returned the new limits; the override was not yet removed at this point, so this is not considered a live verification of the new progressive/budget logic.

## 8. Known Remaining Items and Follow-up

- Live verification of the new logic under a real model depends on the scheduled restart below; after restart, first confirm the tool surface recovers to ≥115, old session 916 can continue, and no new `reserve_denied`.
- auto-review is still a real additional token cost, just no longer crowding out the main budget; when not needed, it is recommended to switch the session permission from auto back to normal mode.
- `costMicros` still requires the operator to fill in the price table according to actual routing, otherwise that bucket is unprotected.
- M1 is still a session-level cumulative budget, not a rolling window; limit adjustment/reset is still an explicit manual operation (intentionally avoiding the model raising its own limit).
- Code changes not committed/pushed (following this repository's convention of not committing on its own); not published to npm.

## 9. Rollback

- Code: `git stash push` or `git checkout -- src tests docs/DETAIL.md CHANGELOG.md package.json`, and delete the 3 newly added scripts/*.mjs|ps1; uncommitted state can be discarded directly.
- live config: retrieve `package.json` (originally without cairnline bundle), `cordis.patch.yml` (originally without emergency block) from snapshot `files/`; to revert to the old ledger, overwrite with snapshot `ledger/events.jsonl` (will lose limit events appended afterward, not recommended unless new events are preserved).
- Not recommended to restore the old `0.1.0-alpha.0` progressive default-on; if the old version must be used, permanently set `progressiveTools:false` in the live patch.

## 10. Execution Record (Scheduled Restart)

- Final re-verification before restart: `node scripts/check.mjs` exit 0; `node --test` exit 0 (35/35).
- Registered one-time restart task: `Cairnline-DshRepair-20261220-002119`, trigger time **2026-12-20 00:23:50**, running as `<operator>` interactive identity; action is to call the hardened `restart-dsh.ps1 -Profile web -RestartOnlyIfRunning -SelfDeleteTask <self> -RemoveProfileOverrideMarker "# cairnline repair 20261220"`.
- Registered post-start health check task: `Cairnline-HealthCheck-20261220-002119`, trigger time **2026-12-20 00:24:37**; script `$DSH_HOME/state/20261220-cairnline-repair/post-restart-health.ps1` waits for the new dsh PID, checks port 3080, HTTP status, profile bundle/emergency marker removal, process liveness, and appends results to `$DSH_HOME/cairnline/logs/repair-health.log`.
- Designed behavior: the task kills the old PID 21408 process tree at 00:23:50 → after the old process has exited, the restart script removes the profile emergency override → starts `dsh web` loading **new code** with Node v26.15.0; the health check runs independently of the dsh process, so even if the new process fails to start it leaves a log.
- Live tool surface/old session recovery after restart completion is post-restart verification: see `$DSH_HOME/cairnline/logs/repair-health.log`, `restart.log`, and open old session `916cc06c…` in the UI and send a message to confirm. If the health check fails, roll back per Section 9 or manually inspect stdout/stderr with `dsh --profile web`.
