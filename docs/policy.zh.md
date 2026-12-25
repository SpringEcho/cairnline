# 策略参考（Policy Reference）

> [English](policy.md) | 中文

本页是 Cairnline 内置策略守卫的运维参考。实现位于 `src/policy/`，测试见文末。安全报告/公告流程见 [SECURITY.zh.md](../SECURITY.zh.md)，兼容性见 [compatibility.zh.md](compatibility.zh.md)。

## 判定顺序

`PolicyEngine.evaluate(request)` 先评估内置守卫，返回第一个非 allow 决策，并写入审计 JSONL（`<dataDir>/policy/events.jsonl`）：

1. **fetch 工具 SSRF 守卫**（`web_fetch`、`fetch_url`）→ ruleId `builtin:ssrf`，deny。
2. **shell SSRF 守卫**（pwsh/powershell/bash/sh/zsh/fish/cmd/cmd.exe/shell/terminal/run_command/exec_command/execute_command）→ ruleId `builtin:ssrf-shell`，deny。
3. **敏感文件守卫**（文件/读写工具、shell 命令、write/edit/apply_patch 写入的 helper 脚本内容、subagent/send_message/workflow 提示文本）→ ruleId `builtin:sensitive-file`，默认 `ask`（deny 模式为 deny）。
4. 之后是配置的自定义规则 `policy.rules` 与 grants（若适用）。

## SSRF 守卫（`builtin:ssrf` / `builtin:ssrf-shell`）

拒绝目标包括 loopback、private、link-local、shared（100.64/10）、multicast/reserved/documentation 段、云 metadata IP/主机名（169.254.169.254、fd00:ec2::254、metadata.google.internal/goog/azure.internal、100.100.100.200、168.63.129.16、192.0.0.192）、unspecified 地址以及 IPv6 transition/mapped 形式。十进制/八进制/十六进制 IPv4 经 WHATWG URL 规范化；畸形 URL fail-closed（`invalid-url`）。

shell 守卫还会检查 shell 文本中的私有 host:port、协议相对 URL、PowerShell/curl/wget/fetch/iwr/nc/ssh/python/node 等客户端，并有以下防御性启发式：

- `shell-private-host`：网络客户端与 loopback/private/metadata 主机出现在同一条命令。
- `encoded-network-target`：解码载荷（base64 -d/--decode、FromBase64String、certutil -decode、xxd -r、openssl base64 -d、bytes.fromhex、Buffer.from(...,'base64')）并在同命令中调用网络客户端。
- `encoded-shell-command`：使用 PowerShell/Pwsh `-EncodedCommand` / `-enc`。
- `encoded-shell-execution`：解码载荷后通过管道交给 shell/解释器（bash/sh/zsh/fish/powershell/pwsh/cmd/python/node/iex/Invoke-Expression）。

已知边界：静态字符串检查不是完整 shell 解析器；动态拼接或仅被执行脚本文件里的 URL 不在分析范围。DNS 解析检查需要启用 `policy.ssrfResolveDns` 且有 lookup 可用。

## 敏感文件守卫（`builtin:sensitive-file`）

默认模式为 **ask**：工具调用在触碰受保护路径前需要明确批准。`policy.sensitiveFilesMode: 'deny'` 时命中直接 deny；`policy.sensitiveFilesGuard: false` 关闭内置守卫；`policy.sensitiveFilesAllow` 放行指定路径/basename。

受保护路径类别：

| 类别 | 示例 / 规则 |
|---|---|
| `dotenv` | `.env`、`.env.*`、`.envrc`、`.envrc.*`；安全后缀 `example/sample/template/dist/defaults` 放行 |
| `private-key` | `id_rsa`、`id_dsa`、`id_ecdsa`、`id_ed25519` |
| `key-material` | `*.pem`、`*.key`、`*.p12`、`*.pfx`、`*.jks`、`*.keystore`、`*.kdbx`、`*.keychain-db` |
| `netrc` / `git-credentials` | `.netrc`、`_netrc`、`.git-credentials` |
| `package-registry-token` | `.npmrc`、`.yarnrc`、`.yarnrc.yml`、`.pypirc`、`.terraformrc` |
| `database-password` / `password-file` | `.pgpass`、`.my.cnf`、`.htpasswd` |
| `cloud-credentials` | `.aws/credentials`、`.aws/config`、`.aws/sso/cache/*.json`、`.azure/accessTokens.json`、`.azure/msal_token_cache.json`、`gcloud/credentials.db`、`.config/gcloud/application_default_credentials.json`、`.config/gh/hosts.yml`、`.config/containers/auth.json`、`.terraform.d/credentials.tfrc.json`、`.s3cfg`、`.kube/config`、`.docker/config.json`、`.dockercfg` |
| `os-credential-store` | Windows `Microsoft/Credentials/*`、`Microsoft/Vault/*`、Linux `~/.local/share/keyrings/*` |
| `browser-credential-store` | Chrome `Login Data`、Firefox `logins.json`、`key4.db`、`cookies.sqlite` |
| `shell-history` | `.bash_history`、`.zsh_history`、`.python_history`、`ConsoleHost_history.txt` |
| `cli-credentials` | `.curlrc`、`.wgetrc` |
| `token-file` | `.vault-token` |
| `environment-variables` | 导出进程环境的 shell 命令（`printenv`、裸 `env`、`Get-ChildItem/gci/Get-Item Env:`、`[Environment]::GetEnvironmentVariables()`、`export -p`、`declare -x`、裸 `set`、整体环境对象导出；`/proc/<pid>/environ` 与 `/proc/<pid>/cmdline` 读取 `process.env`/`Bun.env`/`Deno.env`/`os.environ`）；或定向读取秘密命名环境变量（`$env:NAME`、`${NAME}`、`%NAME%`、`Env:\NAME`、`process.env.NAME`、`os.environ[...]`、`os.getenv(...)`，名字含 TOKEN/SECRET/KEY/APIKEY/PASSWORD/PASSWD/CREDENTIAL/AUTH/PRIVATE） |
| `system-credential` | `/etc/shadow`、`/etc/gshadow`、`/etc/master.passwd`、`/etc/ssh/ssh_host_*_key`、`/run/secrets/*`、`/var/run/secrets/kubernetes.io/serviceaccount/token`, `C:\\Windows\\System32\\config\\SAM|SECURITY` |
| `local-service-socket` | `/var/run/docker.sock`, `/run/docker.sock`, `/run/containerd/containerd.sock`, `/var/run/podman/podman.sock`, `/run/crio/crio.sock` |
| `custom-sensitive` | 用户自定义 `policy.sensitiveFilesExtraPaths`（字面路径、basename、路径后缀，或程序化构造时的 RegExp） |

其他行为：

- **Windows NTFS ADS**：分类时去除备用数据流后缀，`.env::$DATA`、`.env:stream`、`id_rsa::$DATA`、`secrets.pem:stream`、`.aws\credentials::$DATA` 不能绕过；`.env.example::$DATA` 仍放行。
- **委派路径**：文件工具、shell 命令、write/edit/apply_patch 写入且含内容访问提示的 helper 脚本、subagent/send_message/workflow 自由文本都会被检查。
- **allow 列表**：`policy.sensitiveFilesAllow` 按规范化路径、basename 或原始 basename 匹配；程序化构造时也支持 RegExp allow 规则。
- **extraPaths**：`policy.sensitiveFilesExtraPaths`（JSON 配置为字符串；程序化构造可为字符串或 RegExp）。字面字符串匹配完整规范化路径、basename 或路径后缀（如 `config/my-token.txt`）；RegExp 也会从 shell/helper/subagent 文本中按 token 提取匹配。

## 默认配置键

| 键 | 默认 | 含义 |
|---|---|---|
| `policy.ssrfGuard` | 启用 | fetch 工具与 shell 的内置 SSRF 检查 |
| `policy.ssrfShellGuard` | `true`（除非显式 false） | shell 网络 SSRF 守卫 |
| `policy.ssrfResolveDns` | 按配置 | 解析主机名并检查每个返回地址 |
| `policy.ssrfFailClosed` | 未设置时 `false` | DNS/解析错误时 fail-closed |
| `policy.sensitiveFilesGuard` | `true`（除非显式 false） | 内置敏感文件守卫 |
| `policy.sensitiveFilesMode` | `ask` | `ask` 或 `deny` |
| `policy.sensitiveFilesAllow` | `[]` | 免于敏感文件守卫的 allow 条目 |
| `policy.sensitiveFilesExtraPaths` | `[]` | 额外敏感路径字符串/模式 |
| `policy.rules` | 配置 | 内置守卫之后评估的自定义规则 |
| `policy.grantTtlMs` / `policy.grantUses` | 配置 | 审批 grant 的 TTL 与可用次数 |

## 审计、审批与边界

- 非 allow 决策写入 `<dataDir>/policy/events.jsonl`，包含 ruleId、category、callId、sessionId、argsDigest、reason。
- grant/审批是按工具调用显式授予的；`ask` 是人工门槛，不是加密或 DLP，已批准的读取仍会返回内容给调用方。
- 分类基于路径/名称/token 启发式，不读取秘密文件内容（避免递归）；改名/编码/非常规凭据文件可能漏报，可用 `policy.sensitiveFilesExtraPaths` 补充。
- 编码/混淆命令检测刻意保守；正常使用 PowerShell `-EncodedCommand` 或"解码→管道解释器"的合法操作在 agent shell 工具中会被拒绝，应改用显式脚本/普通命令。
- 这些守卫是纵深防御，不是内核沙箱；威胁模型见 [DESIGN.zh.md](DESIGN.zh.md) §9.7/§16 与 [SECURITY.zh.md](../SECURITY.zh.md)。

## 测试

- `tests/shell-ssrf-guard.test.js`（12 tests：URL、IPv4/IPv6 混淆、DNS、启发式、编码载荷、编码 PowerShell/解码→解释器、插件接线）
- `tests/sensitive-file-guard.test.js`（4 tests）
- `tests/sensitive-file-guard-hardening.test.js`（37 tests：扩展凭据位置、extraPaths、OS 凭据库、ADS、环境导出、策略引擎模式）
- 相关 ADR：[0091](adr/0091-shell-network-ssrf-guard.md)、[0092](adr/0092-sensitive-file-guard.md)、[0096](adr/0096-sensitive-file-guard-hardening.md)

## 加固覆盖摘要（截至 2026-12-26，ADR-0091/0096 追加）

- **凭据存储**：`.envrc` 变体、Vault token、pip/pip.ini、Cargo/RubyGems 凭据、XDG/经典 git credentials、Docker/Kube/gcloud/Azure/gh/containers/terraform 凭据、OS keyrings、浏览器凭据库、`/etc/shadow`、SSH host key、AD `ntds.dit`/`NTUSER.DAT`、`/etc/kubernetes/*.conf`、docker/containerd/podman/crio socket、curlrc/wgetrc、shell 历史文件、Windows NTFS ADS、`extraPaths`。
- **环境读取**：`$env:NAME`、`${NAME}`、`%NAME%`、`Env:\NAME`、`[Environment]::GetEnvironmentVariable()`、`process.env`/`Bun.env`/`Deno.env.get()`、`os.environ[...]/.get()`、裸 `environ` 与 `environ as X`/`os as Y` 别名、bash `${!NAME}`、`declare -p NAME`、PowerShell `Get-Variable ... NAME`。
- **整体导出**：`printenv`、裸/绝对路径 `env`（含 `-0`/`--null`/`--`/`command env`）、`Get-ChildItem Env:`、`export -p`、`declare -x`、裸 `set`、`process.env`/`Deno.env.toObject()`、`os.environ.copy()/items()/keys()/values()`、`/proc/<pid>/environ|cmdline`。
- **helper/委派**：写入代码或 subagent/send_message/workflow 文本中的 curl/wget `@file`、tar/zip/unzip/zcat/dd/7za/Expand-Archive、base64/scp/rsync/grep/awk/sed、.NET `ReadAllText/ReadAllBytes`、Ruby `File.read`、Java `Files.read` 等引用秘密文件均进入审批；shell 参数键 `command/code/input/script/数组` 统一提取。
- **Shell SSRF**：无 scheme 混淆 IPv4/IPv6（十进制/hex/八进制/短形式/zone/userinfo/`--resolve`/`--connect-to`）、数据库/容器/git 网络客户端访问 loopback/private、编码命令检测。
- 测试：`shell-ssrf-guard` 12 + `sensitive-file-guard` 4 + `sensitive-file-guard-hardening` 37 = 53 条守卫用例（全量 408 tests，check 206 modules）。
