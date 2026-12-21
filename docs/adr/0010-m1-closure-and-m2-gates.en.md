> [中文](0010-m1-closure-and-m2-gates.md) | English

# ADR-0010: Close M1 as M1.1 usable; Convert Remaining Exit Items into M2 Gates

- Status: Accepted
- Date: 2026-12-20
- Supersession scope: Only supersedes the original M1 exit criteria wording in `docs/DESIGN.md` §14 (and any conflicting "M1 complete" framing); does not supersede ADR-0009's budget roll-up semantics, nor lower the long-term goals of G1–G8.

## Background

`0.1.0-alpha.0` / `0.1.1-alpha.0` have delivered an installable DSH bundle and, after the live incident fix on 2026-12-20, pass 39 local tests, 11 deterministic fixtures, and GitHub Actions dual-platform CI. However, strictly against the M1 exit criteria frozen at M0, four items still lack passing evidence:

1. **Progressive disclosure of the skill catalog**: Currently only library functions in `src/context/skills.js` exist; not wired into the DSH built-in skill catalog; DSH 0.3.0-rc.2 has no ready-made replacement seam.
2. **Exact token metering**: Ships a CJK-aware estimator + pluggable adapter; no exact tokenizer by default, and ≤3% error on supported routes has not been measured.
3. **Real A/B baseline**: The baseline for the existing 11 eval fixtures is a naive behavior control, not a real trajectory comparison between vanilla DSH and Cairnline; the headless mock's 27→22 tools and 5583→4360 estimated tokens are only narrow validation.
4. **Cost accounting**: `costMicros` defaults to 0 with no price table; no monetary cost report for "the same task" has been produced yet.

Continuing to leave M1 open would prevent an already usable alpha version with fixed incident root causes from being clearly named externally, and would let M2's Mission Runtime be indefinitely held back by the old framing. Following route 2, formally redraw the boundary rather than pretend completion.

## Decision

### 1. M1 is formally closed as "M1.1 usable (`0.1.1-alpha.0`)"

M1's completion framing is changed to "an installable and usable M1.1 subset," with acceptance based on existing evidence:

- Installable bundle (single package `@cairnline/bundle`), live `web` profile verified enabled and surviving restart after the fix;
- JSONL event log as source of truth + SQLite projection; budget `reserve/settle/release`, session total parent account + aux sub-account roll-up (ADR-0009), manual recovery CLI `scripts/budget-admin.mjs`;
- CJK-aware token estimation + tokenizer adapter interface + usage calibration records (explicitly not claiming "exact");
- Progressive tool disclosure: fail-open deny-list (host ∪ agent scope, `tools/change` refresh), `cairnline_tool_search` / `cairnline_tool_activate`; skill catalog is library functions only;
- Declarative policy rules, scoped approval memory/grants (TTL, count, revocation, deny cannot be bypassed), SSRF guard (entry URL static check + optional DNS; redirects not re-checked);
- 11 deterministic regression fixtures (not a vanilla DSH A/B benchmark), 39 unit/integration tests, GitHub Actions dual-platform CI green;
- Documentation honestly states scope (DESIGN §19, DETAIL, README, ROADMAP, CHANGELOG).

Status wording: **M1 closed as M1.1 usable (partial scope), not claiming G1–G8 achieved**. `0.1.1-alpha.0` remains an alpha prerelease; the version number does not change due to this ADR.

### 2. Unfinished original M1 exit items become mandatory M2 gates

The following four items are no longer counted as M1 debt, but as **M2 entry/exit conditions**; until satisfied, M2 cannot be closed, nor may G2/G5/G7 be publicly claimed as achieved:

| Gate | Requirement | Acceptance evidence |
|---|---|---|
| **G1 Progressive disclosure of skill catalog** | Wire the compact catalog + on-demand loading into the real DSH skill path (replace the built-in skill tool/provider or provide an upstream-acceptable seam adapter); catalog body no longer fully resident | Measured reduction in resident catalog tokens for a fixed skill set (including long Chinese/English descriptions) under vanilla DSH vs Cairnline; on-demand top-k loading correct; if upstream has no seam, record the adopted alternative and a new ADR |
| **G2 Exact token metering** | At least one supported route wired to a real tokenizer adapter; compare against provider usage on mixed Chinese/English + JSON schema + tool definition samples | Record mean absolute error / max error; target remains G5's ≤3% (if measurement proves the target unreachable for the chosen route, re-set the target via a new ADR rather than silently relaxing it) |
| **G3 Real A/B baseline** | Real-run comparison of a fixed fixture set on vanilla DSH vs Cairnline; include at least one long session with ≥400k input tokens (including `auto-review`) and one large MCP tool catalog scenario | Reproducible report: completion rate, false completion rate, recovery rate, human intervention, cost, context tokens, resident tool schema volume, security denials; this ADR's 27→22 / 5583→4360 narrow validation must not substitute for that report |
| **G4 Cost accounting and budget semantics** | Configure at least one real route price table and produce monetary cost for the same task; Mission Runtime introduces an explicit `mission:<id>:total` parent account covering execution/evaluation/aux; clarify whether `wallMs` is a hard block and its window semantics | Ledger events can export a task cost report; parent account roll-up covers all sub-accounts; cost/duration no longer default to "nominal values" without explanation |

### 3. Order of M2

1. First complete the baseline for the four gates in the table above (can be parallel);
2. Then build Mission Runtime (persistence, evaluator, crash recovery, structured compaction backend);
3. Then build the durable workflow / worktree etc. planned for M2 (still following the original DESIGN roadmap).

### 4. Process and safety constraints (from the 2026-12-20 incident)

- Any code change affecting live-running plugins must first be validated via an external staging copy; untested code must not directly overwrite live dependency paths;
- Tool disclosure remains fail-open (unknown tools are not hidden); constructing allow-lists from incomplete catalogs is prohibited;
- Budget hard blocks are placed only at the seam where real spending occurs (`llm/stream`); tool calls remain available; recovery must be human-performable via `budget-admin.mjs`; separate envelopes for main conversation and auxiliary calls must not by default be treated as two non-aggregating totals;
- Real long-session + `auto-review` regression must be part of M2 gate G3, not just short-session smoke.

## Consequences

- **Positive**: M1 can be honestly closed as `M1.1 usable`; the version can be released externally as alpha; M2 starts with a clear, verifiable debt list; "M1 complete" is no longer used to mask missing evidence.
- **Cost**: Externally cannot claim "M1 fully complete per original standard"; `0.1.1-alpha.0` still carries alpha risk; skill catalog replacement may be affected by missing upstream seams, requiring explicit design in M2 or upstream changes.
- **Unchanged**: G1–G8 long-term goals, other decisions in ADR-0001..0009 (especially non-fork, MIT, M3 container mandatory, evaluator separated by default, JSONL source of truth).
