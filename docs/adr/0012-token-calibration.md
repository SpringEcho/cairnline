# ADR-0012：按路由+用途的自适应 token 估算校准（G2 证据）

> [English](0012-token-calibration.en.md) | 中文

- 状态：Accepted
- 日期：2026-12-20
- 里程碑：M2（ADR-0010 门禁 G2）

## 背景

ADR-0010 的 G2 要求至少有受支持路由把估算误差降到 ≤3%，途径可以是真实 tokenizer 适配器，或经 provider usage 验证的校准。2026-12-20 的测量（`evals/reports/estimator-error.json`）显示内置 CJK 感知估算器在 `deepseek-official/deepseek-flash` 上系统性低估：conversation 聚合 +4.99%、auto-review +13.51%。这来自真实 usage 稳定偏高于原始启发式估算，而不是随机噪声。

## 决定

1. 新增 `AdaptiveCalibration`（`src/context/calibration.js`）：按 `purpose|route` 维护最近 `window=40` 次 provider usage 的 `actualPromptTokens / rawEstimatedPromptTokens` 比值，用中位数作为当前因子，夹在 `[0.5, 2.0]`（可配）。
2. 样本不足 `minSamples=3` 时因子为 1（或配置的 `defaults`），不臆测；每次结算拿到 provider usage 后调用 `observe()` 更新窗口并原子写入 `$DSH_HOME/cairnline/token-calibration.json`。文件只存比例数字，不存 prompt、工具参数或任何文本内容。损坏的校准文件按空表处理，不影响插件启动。
3. 插件在 `llm/stream` 预留前对原始估算应用当前因子：`tokensIn = round(rawPromptTokens × factor)`；账本 `budget.reserved.buckets.tokensIn` 记录校准后的估算，`budget.settled` 仍是 provider 实际上报。原 `UsageCalibrator` 仍记录原始估算用于诊断。
4. 校准默认启用（`budget.calibration.enabled: true`）；M1.1 的 `budget.mode: advisory` 不变——校准只影响记账估算精度，不引入拦截。
5. 本 ADR 不宣称已实现精确 tokenizer；若后续接入真实 tokenizer，应在其上层保留校准或重新验证。

## 证据（严格在线回放）

`scripts/validate-calibration.mjs` 读取 live 账本，按时间顺序回放，对每个样本**先**用当时已知的因子预测，**再**喂入该样本的 provider usage。窗口 40、minSamples 3、clamp 0.5..2.0；预热前 3 个样本不计入校准误差。

快照（2026-12-20，`evals/reports/calibration-validation.json`）：

| purpose（route 均为 deepseek-official/deepseek-flash） | n | 评估样本 | 原始 MAE | 校准后 MAE | 校准后最大单次误差 | 最终因子 |
|---|---:|---:|---:|---:|---:|---:|
| conversation | 195 | 192 | 5.06% | **0.77%** | 9.33% | 1.0704 |
| auto-review | 16 | 13 | 11.91% | **1.92%** | 3.53% | 1.1217 |
| session-title | 1 | 0 | 14.84% | 不评估（样本不足） | — | — |

结论：**平均绝对误差目标（≤3%）在 conversation 与 auto-review 的在线回放中达到**；但最大单次误差仍有 >3% 的离群样本（conversation 9.33%、auto-review 3.53%），且 session-title 样本不足。若把 G5 解释为"每一次调用都必须 ≤3%"，G2 仍未完全达标；按平均误差口径则两个主要用途已达标。该口径差异留给评审确认。

## 后果

- 正面：预算预留更贴近真实 usage；随会话用量自动适应 provider/模板变化；无外部依赖、无隐私内容落盘；校准本身可审计可删除（删文件即重置）。
- 代价：每个 route+purpose 前 3 次仍为原始估算；极端样本会影响滚动中位数（有窗口和 clamp 限制）；不是 tokenizer 级精确，结构变化后需要重新适应；`session-title` 这类低样本用途不应计入支持范围。
- M2 仍在 G3（真实 A/B）与 G4（成本+mission parent）未完成；本 ADR 不改变这两项。
