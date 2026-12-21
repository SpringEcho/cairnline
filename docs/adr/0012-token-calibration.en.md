> [中文](0012-token-calibration.md) | English

# ADR-0012: Adaptive token estimation calibration per route+purpose (G2 evidence)

- Status: Accepted
- Date: 2026-12-20
- Milestone: M2 (ADR-0010 gate G2)

## Background

G2 of ADR-0010 requires at least one supported route to reduce estimation error to ≤3%, either via a real tokenizer adapter or via calibration validated against provider usage. Measurements on 2026-12-20 (`evals/reports/estimator-error.json`) show that the built-in CJK-aware estimator systematically underestimates on `deepseek-official/deepseek-flash`: conversation aggregate +4.99%, auto-review +13.51%. This comes from real usage being consistently higher than the raw heuristic estimate, not from random noise.

## Decision

1. Add `AdaptiveCalibration` (`src/context/calibration.js`): per `purpose|route`, maintain the `actualPromptTokens / rawEstimatedPromptTokens` ratio over the most recent `window=40` provider usage samples, use the median as the current factor, clamped to `[0.5, 2.0]` (configurable).
2. When samples are fewer than `minSamples=3`, the factor is 1 (or the configured `defaults`), with no guessing; after each settlement receives provider usage, call `observe()` to update the window and atomically write `$DSH_HOME/cairnline/token-calibration.json`. The file stores only ratio numbers, no prompts, tool arguments, or any text content. A corrupted calibration file is treated as an empty table and does not affect plugin startup.
3. Before reserving in `llm/stream`, the plugin applies the current factor to the raw estimate: `tokensIn = round(rawPromptTokens × factor)`; the ledger's `budget.reserved.buckets.tokensIn` records the calibrated estimate, while `budget.settled` remains the provider's actual reported value. The original `UsageCalibrator` still records the raw estimate for diagnostics.
4. Calibration is enabled by default (`budget.calibration.enabled: true`); M1.1's `budget.mode: advisory` is unchanged—calibration only affects accounting estimate accuracy and introduces no blocking.
5. This ADR does not claim to have implemented an exact tokenizer; if a real tokenizer is integrated later, calibration should be retained on top of it or re-validated.

## Evidence (strict online replay)

`scripts/validate-calibration.mjs` reads the live ledger and replays it in chronological order, for each sample **first** predicting with the factor known at that time, **then** feeding in that sample's provider usage. Window 40, minSamples 3, clamp 0.5..2.0; the first 3 warm-up samples are not counted in calibration error.

Snapshot (2026-12-20, `evals/reports/calibration-validation.json`):

| purpose (route is deepseek-official/deepseek-flash for all) | n | Evaluated samples | Raw MAE | Calibrated MAE | Calibrated max single error | Final factor |
|---|---:|---:|---:|---:|---:|---:|
| conversation | 195 | 192 | 5.06% | **0.77%** | 9.33% | 1.0704 |
| auto-review | 16 | 13 | 11.91% | **1.92%** | 3.53% | 1.1217 |
| session-title | 1 | 0 | 14.84% | Not evaluated (insufficient samples) | — | — |

Conclusion: **the mean absolute error target (≤3%) is met in online replay for conversation and auto-review**; however, the max single error still has outlier samples >3% (conversation 9.33%, auto-review 3.53%), and session-title has insufficient samples. If G5 is interpreted as "every single call must be ≤3%", G2 is still not fully met; under the mean-error criterion, the two main purposes have met the target. This criterion difference is left for review confirmation.

## Consequences

- Positive: budget reservations are closer to real usage; automatically adapts to provider/template changes as session usage accumulates; no external dependencies, no private content written to disk; calibration itself is auditable and deletable (deleting the file resets it).
- Cost: the first 3 calls per route+purpose still use the raw estimate; extreme samples can affect the rolling median (bounded by window and clamp); not tokenizer-level exact, requires re-adaptation after structural changes; low-sample purposes like `session-title` should not be counted as supported.
- M2 is still incomplete on G3 (real A/B) and G4 (cost + mission parent); this ADR does not change those two.
