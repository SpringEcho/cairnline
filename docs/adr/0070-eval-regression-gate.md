# ADR-0070：M4 评测回归门禁（基线对比 + 阈值 fail-closed）

> [English](0070-eval-regression-gate.en.md) | 中文

- 状态：Accepted；日期：2026-12-20；里程碑：M4 `0.4.0-alpha.0`

## 实现 `src/eval/regression-gate.js`

- `DEFAULT_REGRESSION_THRESHOLDS`：taskSuccessRate/crashRecoveryRate 绝对下降 0.05、falseCompletionRate 绝对上升 0.02、costPerTask/meanToolErrors/meanRetries/p95LatencyMs/meanPromptTokens/meanHumanInterventions 相对上升 20%、securityLeaks 上升 0。
- `evaluateRegressionGate({baseline,current,thresholds?,minSamples?})`：
  - 指标方向：higher（taskSuccessRate、crashRecoveryRate）、lower（其余）；
  - 比率/成本/延迟/token/错误/重试/人工干预按相对变化 ratio=(current-baseline)/|baseline| 比较；成功率/假完成/恢复率/泄露数按绝对 delta；
  - 阈值可覆盖；缺失或非数值指标进入 `skipped` 而不是当 0 通过；无任何可比指标 fail-closed（pass=false）；
  - `minSamples`：baseline/current 报告显式 samples/n 低于阈值则 insufficientSamples=true, pass=false；
  - 返回 `{pass, insufficientSamples, regressions, skipped, checked}`，每个 regression 带 metric/direction/baseline/current/delta/ratio/limit/message。
- `assertRegressionGate(args)`：失败抛 `EVAL_REGRESSION_GATE_FAILED` 带 `.result`，适合 CI。
- 导出 `evaluateRegressionGate`、`assertRegressionGate`、`DEFAULT_REGRESSION_THRESHOLDS`。
- 证据：`tests/regression-gate.test.js` **3/3**（无回归通过、成功率/假完成/成本/恢复率/延迟/token 回归检出、自定义阈值、样本不足 fail-closed、无可比指标 fail-closed、缺失指标 skipped）。

## 仍未完成

- 尚未把回归门禁接入真实 CI workflow / eval 报告自动生成；尚未产出完整 baseline 对比报告（vanilla DSH vs Cairnline、M4 全指标）；M4 其他项见 `docs/m4-gates.md`。
