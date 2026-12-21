# M2 验收报告（0.2.0-alpha.0）

> [English](m2-acceptance.en.md) | 中文

- 日期：2026-12-20
- 结论：**M2 按声明范围收口**。ADR-0010 四项门禁 G1–G4 通过（ADR-0013/0014/0015）；Mission Runtime 切片 ADR-0016–0031 交付；真实 DSH headless 宿主强杀恢复验收 **PASS（9/9 checks）**，falseCompletionRate=0；全仓库测试 **106/106**、19 个 eval 套件通过。

## 1. ADR-0010 门禁（M2 强制）

| 门禁 | 结果 | 证据 |
|---|---|---|
| G1 技能目录压缩/渐进披露 | 通过（A 口径；自动 top-k 放未来） | ADR-0013；`evals/reports/m2-gates.*`、`ab-smoke` |
| G2 自适应 token 校准 | 通过（均值误差目标；精确 tokenizer 放未来） | ADR-0014；`evals/reports/m2-gates.*`、`validate-calibration` |
| G3 真实 vanilla DSH A/B 基线 + 成本 + 恢复 + 安全 | 通过（声明范围；真实 DeepSeek API） | ADR-0014/0015；真实成本 ¥1.139038；recovery 3/3；security 4/4 |
| G4 官方峰谷价目 + mission 父账户 | 通过 | ADR-0015；`budget/mission`、`missions.json` |

## 2. Mission Runtime 切片（ADR-0016–0031）

- ADR-0016 事件溯源状态机/CAS/epoch/评估/重试/orphan/预算绑定
- ADR-0017 EffectLedger + MissionDriver + Function adapter
- ADR-0018 ArtifactStore + 结构化 Handoff + checkpoint/evidence 校验
- ADR-0019 DSH subagent worker/evaluator adapter（FakeSubagents 验证）
- ADR-0020 workspaceCommit git 校验 + ArtifactStore stats/delete/gc
- ADR-0021 自动 tool→effect 拦截 + attempt session binding
- ADR-0022 插件级 MissionRuntime/cairnline_workflow/tools/execute 接线
- ADR-0023 opt-in 85/15 execution/evaluation 角色预算子账户
- ADR-0024 预算耗尽自动 blocked(evaluator-budget-exhausted/budget-exhausted) + role parent 修复
- ADR-0025 MissionSupervisor tick（orphan 恢复、预算恢复自动 resume、可选驱动、timer）
- ADR-0026 cairnline_workflow 角色化 action ACL（opt-in）
- ADR-0027 评估器只读工具 deny-set + 绑定后即时刷新（opt-in）
- ADR-0028 ArtifactStore pin/unpin + pin-aware GC（配额计入 pinned 字节）
- ADR-0029 结构化 compaction 摘要后端（确定性、预算受限、机器事实/证据/尾部逐字）
- ADR-0030 基础只读看板（localhost HTML/JSON + `scripts/dashboard.mjs`）
- ADR-0031 插件启动自动恢复 + 真实 DSH Host 强杀恢复验收

## 3. M2 退出标准逐条

| 退出条件 | 状态 | 证据 |
|---|---|---|
| ADR-0010 四项门禁全部有可复现证据 | 达成（声明范围） | 见 §1 |
| 强杀 Host 后可自动恢复到可继续状态 | 达成 | `scripts/m2-recovery-smoke.mjs`：真实 DSH 0.3.0-rc.2 headless + 本地 bundle；Host #1 SIGKILL 时 attempt active；Host #2 启动时插件 `autoRecoverOnStart` 在工具调用前自动 orphan 过期 attempt；新 epoch claim 成功 |
| 并完成示例任务 | 达成 | Host #2 真实 DSH 工具调用：claim(epoch2) → submit → evaluate(pass) → status；`mission.completed`，events 13 |
| 假完成率有度量 | 达成 | `completedTasks=1, passWithEvidence=1, passWithoutEvidence=0, falseCompletionRate=0` |
| 完成必须带证据 | 达成 | evaluation `pass` 携带 `sha256:aaa…`，evidenceCount=1；报告 `evals/reports/m2-host-recovery.{json,md}` |

## 4. 真实 Host 恢复报告摘要

- 环境：DSH 0.3.0-rc.2 / Node v26.15.0 / 临时 DSH_HOME + headless profile + `dsh plugin add` 本地 bundle。
- Provider：确定性回环脚本化 Messages 服务（不是真实 API provider；真实 API A/B 见 G3）。
- 强杀前：6 条 mission events，含 `mission.started`、`attempt.started`，无 `mission.completed`。
- 强杀后：Host #2 exit 0；`attempt.orphaned` reason `lease-expired`；两次 claim `1:worker-session-1:mock-worker-1` / `2:worker-session-2:mock-worker-2`；`mission.completed`；task pass；evaluation pass + evidence。
- 脚本断言 9/9 PASS；详见 `evals/reports/m2-host-recovery.md`。

## 5. 已知限制与后续（不阻塞本次 M2 声明范围收口）

- 真实 Host 验收使用脚本化 provider；未做真实 API provider 的强杀恢复实跑（G3 真实 provider A/B 属门禁证据）。
- 结构化 compaction 为独立摘要后端（ADR-0029），尚未注册为 DSH `CompactionEngine` 替换 `compaction-basic`；未接 LLM 自由摘要/seq 查询。
- 基础看板为独立本地只读 HTML/JSON 服务 + CLI（ADR-0030），尚未嵌入 DSH Web client slot；无认证/写操作/事件推送。
- `MissionSupervisor` 定时器不自动启动；无多实例单写者锁；无自动提额/重试策略；startup auto-recovery 只回收过期租约。
- ACP/CLI/容器 adapter、并行 DAG、合并队列、HITL、worktree/容器隔离属 M3 后续。
- 精确 tokenizer 与自动 top-k 技能检索按 ADR-0013/0014 决定放未来版本。
