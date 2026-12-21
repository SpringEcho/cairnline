# ADR-0001：采纳本设计并定名 Cairnline

> [English](0001-adopt-design-and-name.en.md) | 中文

- 状态：Accepted
- 日期：2026-12-19
- 里程碑：M0

## 背景

DSH 0.3.0-rc.2 是干净、可替换的 agent 内核，但仍是 turn 级 harness。我们要做一个更强大的 harness 并公开分发（MIT）。同时需要确认项目名称在 npm 与 GitHub 上未被占用。

## 决定

1. **采纳 `docs/DESIGN.md` 作为治理性设计文档**（Frozen v1.0），路线为 **Harness+ 叠加层**：不 fork、不原地 patch DSH 内核，以 DSH bundle / 插件形态交付，通过现有 seam 替换实现。
2. **项目定名 `Cairnline`**：cairn（路标石堆，旅途中每个可核验的停留点）+ line（路线）。
3. **仓库**：`https://github.com/SpringEcho/cairnline`，公开，MIT。
4. **npm**：目标 scope `@cairnline/*`（2026-12-19 查询 registry 无任何占用）。发布时注册；若被抢注，回退到当时均空闲的单包名 `dsh-cairnline` / `cairnline-harness`。
5. **治理**：MIT + DCO（`Signed-off-by`），不要求 CLA；维护者制 + RFC/ADR。版权行 `Copyright (c) 2026 Cairnline contributors`。

## 命名查重记录（2026-12-19，工程查重，非法律意见）

| 名称 | npm | GitHub / 领域 | 结论 |
|---|---|---|---|
| Marathon（原工作名） | `dsh-marathon` 0.0.2 已被其他维护者占用；`marathon` 亦存在 | 被他人用于 DSH 长任务插件 | 弃用 |
| Longhaul | `longhaul` 空闲，但存在 `pi-longhaul` / `pi-longhaul-mem` | `Noah-OS/longhaul`（Claude Code 长会话插件） | 领域近似，弃用 |
| Relayline | 空闲 | `SUPERD6/relayline`（多 agent hand-off） | 领域近似，弃用 |
| Waystation | `dsh-waystation` 1.5.0 已存在 | — | 已被 DSH 插件占用，弃用 |
| Longwatch / Longkeep / Perdura | 空闲 | 各有同领域 agent 项目 | 领域近似，弃用 |
| **Cairnline** | `cairnline`、`dsh-cairnline`、`cairnline-harness` 均 404；`@cairnline` scope 无包 | `cairnline in:name` 共 6 个以内个人小仓库（最高 1 star，无描述为主），无同名 agent harness 项目；`SpringEcho/cairnline` 404 | **采用** |

商标正式检索未做（非法律意见），安排在 M1 前完成一次基础查询。

## 后果

- 文档、包名、仓库统一使用 Cairnline；`@cairnline/*` 为规划 scope。
- 上游 DSH 处于 rc 期：每个发布钉住已验证的 DSH 版本，CI 做双平台冒烟；不修改安装产物。
- 若发布时 scope 不可用，按第 4 条回退，不阻塞代码。
