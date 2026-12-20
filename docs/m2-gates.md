# M2 门禁状态（ADR-0010）

> 更新：2026-12-20。**M2 进行中；目前没有任何一项门禁被宣告通过。** 本页只记录可复现的证据与下一步，不用“在做”代替“已验收”。

| 门禁 | 状态 | 现有证据 | 距离通过还差什么 |
|---|---|---|---|
| **G1 技能目录渐进披露** | **通过（A 口径，ADR-0013 确认）** | 实现与证据：prepend `agent/pre-step` 压缩 `skill-catalog` 模型可见文本（名称 + 96 字短描述；`source.entries`/digest 与内置按需 `skill` 加载器不变）。隔离 DSH 0.3.0-rc.2 headless + 6 个中英长描述 seeded skills（实际 7 个含 bundled）：目录 **1150 → 396** 估算 token（−65.6%），mock `skill(name=data-pipeline)` 正文 marker 加载成功且 `isError=false` | 自动 top-k 检索过滤**按所有者决定不在本期**，列入未来版本改进；当前全量名称 + 短描述、模型按需加载 |
| **G2 精确 tokenizer + ≤3% 误差** | **通过（A 口径：平均绝对误差 ≤3%，ADR-0013 确认）** | 1) 原始估算：`evals/reports/estimator-error.json` conversation +4.99% 聚合 / 5.16% 平均绝对，auto-review +13.51% / 13.56%。2) ADR-0012 `AdaptiveCalibration`：按 `purpose|route` 维护最近 40 次 `actual/raw` 比值中位数（minSamples 3，clamp 0.5–2.0），只持久化比例数字；`budget.reserved.tokensIn` 记校准后估算。3) 严格在线回放 `evals/reports/calibration-validation.json`：**conversation n=195（评估 192）5.06% → 0.77%；auto-review n=16（评估 13）11.91% → 1.92%**；最大单次离群 9.33% / 3.53%；session-title n=1 不足不评估 | 均值口径已达标；最大单次离群误差记录为已知限制，不阻塞。**精确 tokenizer 适配器（选项 C）放未来版本**，不属于本期要求 |
| **G3 真实 A/B 基线（含长会话 + auto-review）** | **真实基线已产出；货币成本已补（G4a）；待补恢复率/安全拒绝后正式关闭** | `evals/reports/g3-real-ab.{json,md}`（ADR-0013）：单独官方 API key 授权下使用 DeepSeek 官方 API + auto-review（`--permission-mode auto --approval-policy never`），隔离临时 `DSH_HOME`，本地回环代理统计每次请求 usage（不存 prompt/header/key）。**长会话**：2.25M 字符语料，最大单请求 **446,873**（vanilla）/ **445,862**（Cairnline）输入 token；两边 `write` 成功、`g3-result.txt=G3_OK`、exit 0、3 次 API 请求；总输入 1,335,876 vs 1,333,779。**大 MCP 目录**（80 个合成只读工具经 dsh-mcp-client）：常驻工具 **107 → 22**、估算 schema token **14,929 → 4,360（−70.8%）**、总输入 **36,780 → 13,798（−62.5%）**，两边 G3_OK。完成 2/2、假完成 0、人工干预 0；Cairnline ledger 与代理 usage 一致。**货币成本**（ADR-0014，`evals/reports/g3-cost.{json,md}`，官方 CNY 价目表，报告时间周日→offPeak）：longContext ¥0.566129 / ¥0.566139；mcpCatalog ¥0.003598 / ¥0.003172；正式合计 **¥1.139038 CNY**（vanilla ¥0.569727、Cairnline ¥0.569311） | 未覆盖：崩溃恢复率（未注入崩溃）、专门安全拒绝用例（普通 write 均被 auto-review 允许）；每夹具每变体仅 1 次、合成语料/服务器——可复现基线而非统计基准。补齐上述指标后正式关闭 G3；不再引用 mock 结果作为 G3 |
| **G4 成本账 + mission 父账户** | **成本账/官方价目表完成；mission 父账户账本+插件 seam 已完成并测试；待 Mission Runtime 实际接入后正式关闭** | ADR-0014：`PriceTable` 支持官方 CNY 峰谷/缓存命中未命中定价；默认内置 `deepseek-official/deepseek-flash` 与 `deepseek-v4-pro` 官方价格（时段：北京时间周一至五 09–12/14–18 为高峰，其余含周末为空闲；`budget.pricing.holidays` 可配法定节假日）；`costMicros` 默认 micro-CNY，budget 工具显示币种；`scripts/cost-report.mjs` 已产出 `g3-cost` 报告。`src/budget/mission.js` + 插件 `options.missionId`：`mission:<id>:total` 父账户覆盖执行/评估/会话/aux，已有测试验证跨子账户超额拒绝与上卷。**`wallMs` 明确仅展示、不进入预留硬拦截**（窗口从账户创建起算；任务墙钟截止归 Mission Runtime 调度器） | 待 Mission Runtime 真正实现并把 missionId 传入执行/评估调用（当前是 seam + ledger API + 测试，不是完整任务引擎）；G4 在 Mission Runtime 接入后正式关闭 |

## 本轮新增的可复现工具

| 命令 | 作用 | 是否触碰 live profile |
|---|---|---|
| `node scripts/eval.mjs --suite evals/suites/m2-gates.mjs` | 4 个确定性 M2 回归夹具；写 `evals/reports/m2-gates.{json,md}` | 否，纯内存账本 |
| `node scripts/estimate-error.mjs --out evals/reports/estimator-error.json` | 只读聚合 live 账本中估算 vs 提供方实际输入 token 误差；只输出聚合值 | 否，只读账本 JSONL |
| `node scripts/ab-smoke.mjs` | 在 OS 临时目录创建隔离 `DSH_HOME` 与两个 headless profile，loopback mock LLM 跑 vanilla DSH 与 Cairnline 并比较首个请求工具面；结束清理（符号链接安全） | 否，`DSH_HOME` 强制为临时目录；需要本机已安装 DSH（可用 `DSH_INSTALL_DIR` 指定） |
| `node scripts/validate-calibration.mjs --out evals/reports/calibration-validation.json` | 只读账本，严格在线回放自适应 token 校准误差（window 40 / minSamples 3） | 否，只读账本 JSONL |
| `node scripts/cost-report.mjs` | 读取 `g3-real-ab.json` 的 capture 的 token 用量，用官方 CNY 峰谷价目表生成 `g3-cost.{json,md}`（当前报告时间周日为 offPeak） | 否，只读本地报告并写成本报告 |

## G3 真实 A/B 已完成（ADR-0013）

项目所有者授权单独官方 API key 后，已用隔离 `DSH_HOME` + `@deepseek-ai/dsh-experimental-auto-review` 完成真实 provider A/B：长会话夹具（2.25M 字符语料，最大请求 446,873/445,862 输入 token）与大 MCP 目录夹具（80 个合成只读工具，常驻工具 107→22），两份变体均完成 `G3_OK`。报告与限制见 `evals/reports/g3-real-ab.{json,md}`；官方价目表下的正式成本见 `evals/reports/g3-cost.{json,md}`。API key 未进入仓库/报告/日志并已删除临时文件。G3 仍待补恢复率与专门安全拒绝用例。
