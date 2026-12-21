# ADR-0013：M2 门禁口径确认（G1/G2 按 A）与 G3 真实 A/B 基线

> [English](0013-m2-gate-decisions-and-g3-baseline.en.md) | 中文

- 状态：Accepted
- 日期：2026-12-20
- 决策人：项目所有者（本轮对话确认）

## 决定一：G1 按 A 通过

G1（技能目录渐进披露）按既有本地证据通过：

- 实现：prepend `agent/pre-step` 监听器在 `skill-catalog` 消息进入步骤前压缩模型可见文本为“名称 + 96 字短描述”；`source.entries`/digest 与内置按需 `skill` 加载器不变。
- 证据：隔离 DSH 0.3.0-rc.2 headless + 6 个中英长描述种子 skill（实际发现 7 个含 bundled），目录 1150 → 396 估算 token（−65.6%）；mock tool call 加载 `data-pipeline` 返回正文 marker 且 `isError=false`。
- **自动 top-k 检索过滤不在本期范围**；作为未来版本改进（避免误过滤漏技能）。未来可增加模型/查询驱动的检索层，但不得降低当前按需加载正确性。

## 决定二：G2 按 A 通过；精确 tokenizer 放未来版本（C）

G2（精确 tokenizer + ≤3% 误差）按**平均绝对误差口径**通过：

- 默认估算器仍为 CJK 感知启发式；M2 增加 ADR-0012 的 `AdaptiveCalibration`（按 `purpose|route` 的滚动中位数，window 40、minSamples 3、clamp 0.5–2.0，只存数值比例）。
- 严格在线回放（`evals/reports/calibration-validation.json`，deepseek-official/deepseek-flash）：conversation n=195（评估 192）原始 MAE 5.06% → 校准后 **0.77%**；auto-review n=16（评估 13）11.91% → **1.92%**；均值 ≤3% 达标。最大单次离群误差（9.33% / 3.53%）与 session-title（样本不足）记录为已知限制，不作为阻塞项。
- **接入真实模型 tokenizer（选项 C）不作为本期要求**，列入未来版本增强；若未来接入，应保留或重新验证校准。

## 决定三：G3 真实 A/B 基线已执行（使用单独官方 API key）

授权：项目所有者授权使用一条单独的官方 API key 执行 G3，不设预算上限；密钥未写入仓库、报告或日志，运行结束后临时密钥文件已删除。

执行方式：

- DSH 0.3.0-rc.2 headless，隔离临时 `DSH_HOME`；`@deepseek-ai/dsh-experimental-auto-review` 通过 `--patch` 挂载，参数 `--permission-mode auto --approval-policy never`；官方 DeepSeek provider，模型 `deepseek-official/deepseek-flash`。
- 本地回环日志代理统计每个 API 请求的 usage（不保存 prompt/header/key），转发到 `https://api.deepseek.com/anthropic/v1/messages`。
- 两个夹具，各跑一次 vanilla DSH 与 Cairnline：

### 长会话夹具（含 auto-review）

2,250,000 字符 ASCII 参考语料；任务要求模型调用 `write` 写 `g3-result.txt=G3_OK` 后回复 `G3_DONE`。每变体 3 次 API 请求（2 次主对话 + 1 次 auto-review）。

| 变体 | exit | 结果文件 | 常驻工具 | 估算 schema token | 总输入 token | 总输出 token | 最大单请求输入 token | API 请求 |
|---|---:|---|---:|---:|---:|---:|---:|---:|
| vanilla | 0 | G3_OK | 24 | 5318 | 1,335,876 | 145 | 446,873 | 3 |
| Cairnline | 0 | G3_OK | 22 | 4360 | 1,333,779 | 170 | 445,862 | 3 |

- 长会话满足“≥40 万输入 token”（最大单请求约 44.6 万）。
- 主对话调用请求约 446k token，auto-review 请求约 442k token；两边均成功执行 `write` 工具（`isError=false`）并写出 `G3_OK`。
- 在此纯文本长会话中，Cairnline 相对 vanilla 的 prompt token 差 −2,097（−0.2%，主要来自工具 schema 少 958 估算 token）；上下文体积由任务本身决定，不因 Cairnline 而大幅变化——符合预期，不能宣传为长会话大幅降本。

### 大 MCP 工具目录夹具

临时 stdio MCP 服务器经 `@deepseek-ai/dsh-mcp-client` 挂载，暴露 80 个只读合成工具；任务同样 `write` 后回复。每变体 4 次请求（含标题/评审辅助调用）。

| 变体 | exit | 结果文件 | 常驻工具 | 估算 schema token | 总输入 token | 总输出 token | 最大单请求输入 token | API 请求 |
|---|---:|---|---:|---:|---:|---:|---:|---:|
| vanilla | 0 | G3_OK | 107 | 14,929 | 36,780 | 109 | 17,251 | 4 |
| Cairnline | 0 | G3_OK | 22 | 4,360 | 13,798 | 166 | 5,822 | 4 |

- 大 MCP 场景：常驻工具 107 → 22；估算 schema token −70.8%；总输入 token 36,780 → 13,798（−62.5%）；两边均完成写入与回复。

### G3 指标与未覆盖项

- 完成率：两个夹具、两个变体均完成（exit 0，`g3-result.txt=G3_OK`）；假完成 0；人工干预 0（全程无人值守）。
- Token 账：Cairnline ledger settled 与代理汇总逐项一致（长会话 1,333,779 / 170；MCP 13,798 / 166）。
- **未覆盖**：崩溃恢复率（本次 A/B 未注入崩溃）、货币成本（需 G4 真实价目表）、专门的安全拒绝用例（auto-review 均允许了普通项目内 write）。每夹具每变体仅 1 次运行，合成语料/合成 MCP 服务器——是可复现基线，不是统计性基准。
- 因此 G3 状态记为“**真实基线已产出（主要证据已具备），待补恢复率/货币成本/安全拒绝后正式关闭**”，不宣称全指标完成。

## 后果

- G1/G2 可按 A 口径从 M2 门禁中销项；未来版本（exact tokenizer、自动 top-k 检索）仍保留在 ROADMAP/M2 说明中，不属于当前阻塞。
- G3 从“仅 mock 仪表”升级为有真实 provider 数据；缺口明确（恢复率、成本价目表、安全拒绝）。
- G4（真实价目表 + `mission:<id>:total` 父账户）是 M2 当前剩余的主要门禁工作。
- 已脱敏的报告：`evals/reports/g3-real-ab.json`、`evals/reports/g3-real-ab.md`；API key 不进入仓库/报告/日志。
