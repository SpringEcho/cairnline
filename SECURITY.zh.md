> [English](SECURITY.md) | 中文

# 安全策略

## 报告漏洞

**不要为安全问题公开提交 issue、discussion 或 pull request。**

请通过本仓库的 GitHub [Security Advisories](https://github.com/SpringEcho/cairnline/security/advisories/new) 私下报告。如果 advisories 不可用，请通过 GitHub 个人资料 [@SpringEcho](https://github.com/SpringEcho) 联系维护者，并在分享细节之前请求一个私密渠道。

请包含：

- 受影响的版本 / commit 以及 DSH 版本；
- 与该问题相关的 profile 和配置；
- 最小复现步骤或概念验证；
- 影响评估（攻击者能做什么）；
- 任何建议的缓解措施。

我们力求在 72 小时内确认收到报告，并在 7 天内给出状态更新（尽力而为）。我们将与你协调披露事宜；请在发布之前给我们一段合理的时间来发布修复。

## 范围

范围内（一旦代码存在）：

- Cairnline 包：策略引擎、审批/授权、凭据代理、命令/工具中介、沙箱/容器集成、MCP/HTTP 适配器、存储、插件打包和发布流水线。
- 会悄然削弱已记录边界的默认策略和配置。
- 我们已发布包中的供应链问题（例如我们范围内的仿冒包、泄露的发布凭据）。

本仓库范围之外：

- DSH 本身或第三方插件中的漏洞——请向它们的维护者报告（我们乐意协助转达）；
- 明确记录为非目标或残余风险的缺失加固（例如在没有容器后端的情况下运行不受信任的代码）；
- 需要已失陷的主机账户或物理访问权限的问题。

## 支持的版本

| 版本 | 支持情况 |
|---|---|
| M0（仅文档） | 不适用——尚无运行时代码 |
| 0.1.x 及更高版本 | 最新次版本提供安全修复；较旧的次版本尽力而为 |

## 安全公告与发布流程

- 确认影响已发布 Cairnline 版本的安全漏洞会通过本仓库 GitHub Security Advisory（GHSA）发布；在影响与生态适合时申请 CVE。
- 每份公告列明受影响版本/commit、修复版本、严重度、缓解/规避措施与致谢（报告者要求匿名时除外）。
- 公告通过仓库 Security Advisories 页面、GitHub Releases 与 CHANGELOG 的 Security 小节发布；在公告/修复可用之前不会在公开 issue 中披露细节。
- 目标时间线：72 小时内确认收到、7 天内给出状态更新、有效报告通常在 90 天内协调披露（或双方约定更早）。若报告被拒绝或超出范围，我们会说明原因并在可能时指引到正确的维护者。
- 改变默认审批/拒绝行为的策略加固会记录在 ADR 与 CHANGELOG 中，便于运维升级前审查 allow/deny/disable 开关。

## 策略参考

- 运维策略参考：[docs/policy.zh.md](docs/policy.zh.md)。

## 设计意图

Cairnline 的威胁模型和已知限制位于 [docs/DESIGN.md](docs/DESIGN.md) §9.7 和 §16。特别是：Cairnline 本身并不是内核级沙箱；容器后端（从 M3 起为强制要求，随安装一起提供）是预期的强隔离边界，而 Windows 文件策略仍不完整。能够证明已记录边界可被绕过的报告属于范围内。
