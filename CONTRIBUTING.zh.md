> [English](CONTRIBUTING.md) | 中文

# 为 Cairnline 做贡献

感谢你的关注。Cairnline 目前处于 **M0** 阶段（设计已冻结，尚无实现代码）。本指南描述了从 M1 起我们将如何协作。

## 基本规则

- 保持尊重——请参阅 [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.zh.md)。
- 安全问题绝不要发布在公开的 issue 或 pull request 中——请参阅 [SECURITY.md](SECURITY.zh.md)。
- 重大变更从 issue / RFC 开始；当变更涉及架构或默认值时，还需提交一份 [ADR](docs/adr/README.md)。
- 在提议修改 [docs/DESIGN.md](docs/DESIGN.md) 所定义的行为之前，请先阅读该文档。如果你的变更与之相矛盾，请明确说明，并提议修订 ADR。

## 签署（DCO）

我们使用 Developer Certificate of Origin 1.1，而非 CLA。每个提交都必须带有签署：

```
git commit -s -m "docs: clarify budget reservation"
```

这会追加：

```
Signed-off-by: Your Name <you@example.com>
```

通过签署，你证明你有权依据项目的 MIT 许可证提交该贡献。贡献遵循 inbound = outbound 原则，采用 MIT 许可证。

## 提议变更

1. **小型修复**（拼写错误、文档清晰度、测试）：直接提交 pull request。
2. **功能与行为变更**：先提交 feature request issue；注明里程碑（M1–M4）和设计章节。
3. **架构 / 公共 API / 策略默认值 / 安全边界**：使用 RFC 模板提交 RFC issue；一旦达成惰性共识，将结果作为 ADR 记录在 `docs/adr/` 中。
4. **不要**在没有 ADR 的情况下提交修改 `docs/DESIGN.md` 中已冻结决策的 PR。文档是有版本的；`Frozen v1.0` 保持为 M0 基线。

## Pull requests

- 每个 PR 只包含一个逻辑变更；保持 diff 便于审查。
- 标题采用 Conventional Commit 风格：`feat:`、`fix:`、`docs:`、`test:`、`refactor:`、`chore:`、`chore(release):`。
- 关联相关 issue。描述**做了什么/为什么/如何验证**；在相关时附上截图或示例输出。
- CI（从 M1 起）：类型检查、单元测试、许可证检查、在 `ubuntu-latest` 和 `windows-latest` 上的 DSH 兼容性冒烟测试。CI 未通过不予合并。
- 至少需要一名维护者批准。
- 行为变更时更新文档。设计文档是事实来源；ADR 记录决策依据。

## 开发环境搭建（M1）

- 运行时基线：Node.js `>=24.22.3`（DSH 要求 `^24.22.3 || >=26.13.1`）。M1 使用现代 ESM JavaScript，除 Node 内置模块（`node:sqlite`、`node:fs`、`node:crypto`、`node:dns`）外**零运行时依赖**，因此没有构建步骤，开发时也无需安装任何包。
- 命令：`node scripts/check.mjs`（语法 + manifest 检查）、`node --test`（单元/集成测试；默认发现机制）、`node scripts/eval.mjs`（确定性评估套件；写入 `evals/reports/`），或使用 `npm run verify` 运行全部三项。不要将 `tests` 目录作为位置参数传入：Node 24 会将其视为单个测试入口，而不是发现文件。
- 本地开发绝不修改已安装的 DSH 包。进行手动冒烟测试时，创建一个**隔离的** profile（`DSH_HOME=<temp dir>`），使用 `dsh plugin --profile smoke add <checkout>` 安装检出目录，然后启动该 profile。不要将实验指向你的日常 profile。
- 密钥绝不进入仓库、测试、fixture、日志或截图。使用环境变量 / 凭据代理；`.env*` 文件已被忽略。

## 测试与评估

- 缺陷修复需附带回归测试。
- 持久性声明需要崩溃点测试（确认前写入、从检查点恢复、租约过期）。
- 安全规则需要负向测试：被拒绝的操作必须保持被拒绝并被审计。
- 用户可见的“更强大”声明需要在 `evals/` 中有对应条目和基线对比报告；不要在没有可复现 fixture 的情况下添加营销数字。

## 文档语言

- `README.md`、`CONTRIBUTING.md`、`SECURITY.md`、代码注释和 API 文档：英文。
- `docs/DESIGN.md` 和 ADR：目前以中文为主；欢迎提供英文翻译/摘要，并作为后续事项跟踪。保持两种语言之间的链接有效。

## 许可证头

从 M1 起新增的源文件应带有 SPDX 标识符：

```
// SPDX-License-Identifier: MIT
```

第三方代码必须与我们的依赖策略兼容（核心部分采用 MIT / Apache-2.0 / BSD / ISC）。在 PR 中披露新增依赖及其许可证。
