# M2 门禁状态（ADR-0010）

> 更新：2026-12-20。**M2 进行中；目前没有任何一项门禁被宣告通过。** 本页只记录可复现的证据与下一步，不用“在做”代替“已验收”。

| 门禁 | 状态 | 现有证据 | 距离通过还差什么 |
|---|---|---|---|
| **G1 技能目录渐进披露** | **通过（A 口径，ADR-0013 确认）** | 实现与证据：prepend `agent/pre-step` 压缩 `skill-catalog` 模型可见文本（名称 + 96 字短描述；`source.entries`/digest 与内置按需 `skill` 加载器不变）。隔离 DSH 0.3.0-rc.2 headless + 6 个中英长描述 seeded skills（实际 7 个含 bundled）：目录 **1150 → 396** 估算 token（−65.6%），mock `skill(name=data-pipeline)` 正文 marker 加载成功且 `isError=false` | 自动 top-k 检索过滤**按所有者决定不在本期**，列入未来版本改进；当前全量名称 + 短描述、模型按需加载 |
| **G2 精确 tokenizer + ≤3% 误差** | **通过（A 口径：平均绝对误差 ≤3%，ADR-0013 确认）** | 1) 原始估算：`evals/reports/estimator-error.json` conversation +4.99% 聚合 / 5.16% 平均绝对，auto-review +13.51% / 13.56%。2) ADR-0012 `AdaptiveCalibration`：按 `purpose|route` 维护最近 40 次 `actual/raw` 比值中位数（minSamples 3，clamp 0.5–2.0），只持久化比例数字；`budget.reserved.tokensIn` 记校准后估算。3) 严格在线回放 `evals/reports/calibration-validation.json`：**conversation n=195（评估 192）5.06% → 0.77%；auto-review n=16（评估 13）11.91% → 1.92%**；最大单次离群 9.33% / 3.53%；session-title n=1 不足不评估 | 均值口径已达标；最大单次离群误差记录为已知限制，不阻塞。**精确 tokenizer 适配器（选项 C）放未来版本**，不属于本期要求 |
| **G3 真实 A/B 基线（含长会话 + auto-review）** | **真实基线已产出；待补恢复率/货币成本/安全拒绝后正式关闭** | `evals/reports/g3-real-ab.{json,md}`（ADR-0013）：单独官方 API key 授权下使用 DeepSeek 官方 API + auto-review（`--permission-mode auto --approval-policy never`），隔离临时 `DSH_HOME`，本地回环代理统计每次请求 usage（不存 prompt/header/key）。**长会话**：2.25M 字符语料，最大单请求 **446,873**（vanilla）/ **445,862**（Cairnline）输入 token；两边 `write` 成功、`g3-result.txt=G3_OK`、exit 0、3 次 API 请求；总输入 1,335,876 vs 1,333,779。**大 MCP 目录**（80 个合成只读工具经 dsh-mcp-client）：常驻工具 **107 → 22**、估算 schema token **14,929 → 4,360（−70.8%）**、总输入 **36,780 → 13,798（−62.5%）**，两边 G3_OK。完成 2/2、假完成 0、人工干预 0；Cairnline ledger 与代理 usage 一致 | 未覆盖：崩溃恢复率（未注入崩溃）、货币成本（待 G4 真实价目表）、专门安全拒绝用例（普通 write 均被 auto-review 允许）；每夹具每变体仅 1 次、合成语料/服务器——可复现基线而非统计基准。补齐上述指标后正式关闭 G3；不再引用 mock 结果作为 G3 |
| **G4 成本账 + mission 父账户** | 未开始（M2 剩余主要门禁） | 默认 `prices: {}`，`costMicros` 恒为 0；`wallMs` 仅展示；仅有 ADR-0009 的会话总额 + aux 子上卷 | 配置至少一条真实路由价目表并产出同一任务货币成本报告（G3 的真实 token 总量可作为输入）；Mission Runtime 的 `mission:<id>:total` 父账户统一覆盖执行/评估/aux；明确 `wallMs` 是否硬拦截及窗口语义 |

## 本轮新增的可复现工具

| 命令 | 作用 | 是否触碰 live profile |
|---|---|---|
| `node scripts/eval.mjs --suite evals/suites/m2-gates.mjs` | 4 个确定性 M2 回归夹具；写 `evals/reports/m2-gates.{json,md}` | 否，纯内存账本 |
| `node scripts/estimate-error.mjs --out evals/reports/estimator-error.json` | 只读聚合 live 账本中估算 vs 提供方实际输入 token 误差；只输出聚合值 | 否，只读账本 JSONL |
| `node scripts/ab-smoke.mjs` | 在 OS 临时目录创建隔离 `DSH_HOME` 与两个 headless profile，loopback mock LLM 跑 vanilla DSH 与 Cairnline 并比较首个请求工具面；结束清理（符号链接安全） | 否，`DSH_HOME` 强制为临时目录；需要本机已安装 DSH（可用 `DSH_INSTALL_DIR` 指定） |

## 为什么 G3 的真实对照还没有跑

真实 A/B 需要可计费的 provider 调用（长上下文每次约 47 万输入 token，还要叠加 auto-review），本轮没有在未确认额度/凭据的情况下擅自花费。现有 `ab-smoke.mjs` 已把隔离 profile、mock provider、会话日志/账本解析、报告生成做成一条命令；下一步只需提供真实 provider 配置（或授权使用现有凭据并设定预算上限）即可把它扩展为真实夹具运行，并按真实 usage 产出 G3/G2 证据。在那之前，M2 不宣称任何门禁通过。
