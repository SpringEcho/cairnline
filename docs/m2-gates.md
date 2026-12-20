# M2 门禁状态（ADR-0010）

> 更新：2026-12-20。**M2 进行中；目前没有任何一项门禁被宣告通过。** 本页只记录可复现的证据与下一步，不用“在做”代替“已验收”。

| 门禁 | 状态 | 现有证据 | 距离通过还差什么 |
|---|---|---|---|
| **G1 技能目录渐进披露** | **本地通过（候选证据已齐，待评审确认）** | 已接入真实 DSH 路径：`src/context/skill-catalog.js` + `src/index.js` 的 prepend `agent/pre-step` 监听器，在 built-in `skill-catalog` 消息进入步骤前把模型可见文本替换为压缩目录（`context.compactSkillCatalog: true`、`skillCatalogMaxDescriptionLength: 96`）；不改 `source.entries`、技能名或内置 `skill` 加载器。隔离 DSH 0.3.0-rc.2 headless + mock LLM + 临时 `DSH_HOME`/6 个中英长描述 seeded skills（实际发现 7 个含 bundled）：vanilla 目录 **1150** 估算 token → Cairnline **396**（**−65.6%**），exit 0；`evals/reports/ab-mock.md`。按需加载验证：mock `tool_call_success` 调 `skill(name=data-pipeline)`，tool result 含正文 marker 且 `isError=false` | 评审确认是否满足“top-k”口径（当前为全量名称 + 短描述，模型按需选择加载，不是自动 top-k 检索过滤）；如需自动检索，再追加过滤；真实用户 skill 集抽样复测（可选） |
| **G2 精确 tokenizer + ≤3% 误差** | **部分达标（均值口径达标，最大单次误差未达标；无精确 tokenizer）** | 1) 原始估算：`evals/reports/estimator-error.json`（live 账本聚合，无 prompt/参数）为 conversation +4.99% 聚合 / 5.16% 平均绝对，auto-review +13.51% / 13.56%。2) 已实现 ADR-0012 的自适应校准：`AdaptiveCalibration` 按 `purpose|route` 维护最近 40 次 `actual/raw` 比值的中位数（minSamples 3，clamp 0.5–2.0），只落盘比例数字；`budget.calibration.enabled` 默认 true；`budget.reserved.tokensIn` 记校准后估算，settled 仍为 provider 实际。3) 严格在线回放 `scripts/validate-calibration.mjs` → `evals/reports/calibration-validation.json`：**conversation n=195（评估 192）原始 MAE 5.06% → 校准后 0.77%，最大单次 9.33%；auto-review n=16（评估 13）11.91% → 1.92%，最大 3.53%**；session-title n=1 不足不评估 | 评审确认 G5“误差 ≤3%”口径：平均绝对误差口径下 conversation/auto-review 已达标；若要求最大单次 ≤3%，需继续处理离群样本（conversation 9.33%、auto-review 3.53%）。另可接入真实 tokenizer 适配器（当前仍没有）。test: 42/42，含校准窗口/clamp/持久化/损坏回退与插件写入文件用例 |
| **G3 真实 A/B 基线（含长会话 + auto-review）** | 仅完成仪表与确定性回归，**未达标** | 1) `scripts/ab-smoke.mjs`：隔离临时 `DSH_HOME` + loopback mock LLM，vanilla DSH vs Cairnline 同一任务；`evals/reports/ab-mock.md` 结果 vanilla 24 工具 / 5318 估算 schema token，Cairnline 22 工具 / 4360 估算 token（−2 工具，−18.0% 估算 token）；exit 0，账本 2 reserved / 2 settled。**这是 mock 短任务，不是 G3 真实基准。** 2) `evals/suites/m2-gates.mjs`（4/4 通过）：事故流量复现（7×470k 主 + 9×165k aux = 4,775,000）零失败并正确上卷；aux 子限额 20% 生效；主+aux 交替预留 25×4M=100M 后第 26 次被父账户拒绝（无法绕过到 200M）；人工调限事件解除阻塞 | 真实 provider 下跑固定夹具集：至少一条 ≥40 万输入 token 长会话且开启 `auto-review`，外加一个大 MCP 工具目录场景；vanilla DSH 与 Cairnline 同任务对照；产出可复现报告（完成率、假完成率、恢复率、人工干预、成本、上下文 token、工具常驻量、安全拒绝）。mock 结果只能用作回归，不得引用为 G3 通过 |
| **G4 成本账 + mission 父账户** | 未开始 | 默认 `prices: {}`，`costMicros` 恒为 0；`wallMs` 仅展示；仅有 ADR-0009 的会话总额 + aux 子上卷 | 配置至少一条真实路由价目表并产出同一任务货币成本报告；Mission Runtime 的 `mission:<id>:total` 父账户统一覆盖执行/评估/aux；明确 `wallMs` 是否硬拦截及窗口语义 |

## 本轮新增的可复现工具

| 命令 | 作用 | 是否触碰 live profile |
|---|---|---|
| `node scripts/eval.mjs --suite evals/suites/m2-gates.mjs` | 4 个确定性 M2 回归夹具；写 `evals/reports/m2-gates.{json,md}` | 否，纯内存账本 |
| `node scripts/estimate-error.mjs --out evals/reports/estimator-error.json` | 只读聚合 live 账本中估算 vs 提供方实际输入 token 误差；只输出聚合值 | 否，只读账本 JSONL |
| `node scripts/ab-smoke.mjs` | 在 OS 临时目录创建隔离 `DSH_HOME` 与两个 headless profile，loopback mock LLM 跑 vanilla DSH 与 Cairnline 并比较首个请求工具面；结束清理（符号链接安全） | 否，`DSH_HOME` 强制为临时目录；需要本机已安装 DSH（可用 `DSH_INSTALL_DIR` 指定） |

## 为什么 G3 的真实对照还没有跑

真实 A/B 需要可计费的 provider 调用（长上下文每次约 47 万输入 token，还要叠加 auto-review），本轮没有在未确认额度/凭据的情况下擅自花费。现有 `ab-smoke.mjs` 已把隔离 profile、mock provider、会话日志/账本解析、报告生成做成一条命令；下一步只需提供真实 provider 配置（或授权使用现有凭据并设定预算上限）即可把它扩展为真实夹具运行，并按真实 usage 产出 G3/G2 证据。在那之前，M2 不宣称任何门禁通过。
