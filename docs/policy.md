# Policy Reference

> [中文](policy.zh.md) | English

This page is the operator-facing reference for Cairnline's built-in policy guards. The implementation lives in `src/policy/` and is covered by the tests listed at the bottom. Security reporting and advisory process: [SECURITY.md](../SECURITY.md). Compatibility: [compatibility.md](compatibility.md).

## Evaluation order

`PolicyEngine.evaluate(request)` evaluates built-in guards first and returns the first non-allow decision, writing it to the audit JSONL (`<dataDir>/policy/events.jsonl`):

1. **SSRF guard for fetch tools** (`web_fetch`, `fetch_url`) → ruleId `builtin:ssrf`, deny.
2. **Shell SSRF guard** for shell tools (`pwsh`, `powershell`, `bash`, `sh`, `zsh`, `fish`, `cmd`, `cmd.exe`, `shell`, `terminal`, `run_command`, `exec_command`, `execute_command`) → ruleId `builtin:ssrf-shell`, deny.
3. **Sensitive-file guard** for file/read-write tools, shell commands, helper-script content written by write/edit/apply_patch, and subagent/send_message/workflow prompts → ruleId `builtin:sensitive-file`, default `ask` (or `deny` in deny mode).
4. Configured custom rules (`policy.rules`) and grants when applicable.

## SSRF guard (`builtin:ssrf` / `builtin:ssrf-shell`)

Denied target categories include loopback, private, link-local, shared (100.64/10), multicast/reserved/documentation ranges, cloud metadata IPs/hostnames (169.254.169.254, fd00:ec2::254, metadata.google.internal/goog/azure.internal, 100.100.100.200, 168.63.129.16, 192.0.0.192), unspecified addresses, and IPv6 transition/mapped forms. Numeric/octal/hex IPv4 forms are normalized through WHATWG URL parsing; malformed URLs fail closed (`invalid-url`).

Shell guard additionally inspects shell text for private host:port literals, protocol-relative URLs, PowerShell/curl/wget/fetch/iwr/nc/ssh/python/node clients, and denies these defensive heuristics:

- `shell-private-host` — a network client appears together with a loopback/private/metadata host.
- `encoded-network-target` — an encoded payload is decoded (base64 -d/--decode, FromBase64String, certutil -decode, xxd -r, openssl base64 -d, bytes.fromhex, Buffer.from(...,'base64')) and a network client is invoked in the same command.
- `encoded-shell-command` — PowerShell/Pwsh `-EncodedCommand` / `-enc` is used.
- `encoded-shell-execution` — a payload is decoded and piped to a shell/interpreter (bash/sh/zsh/fish/powershell/pwsh/cmd/python/node/iex/Invoke-Expression).

Known scope: static string checks are not a full shell parser; URLs computed dynamically or hidden inside arbitrary script files that are merely executed are not analyzed. DNS resolution checks apply when `policy.ssrfResolveDns` is enabled and a lookup is available.

## Sensitive-file guard (`builtin:sensitive-file`)

Default mode is **ask**: the tool call requires explicit approval before touching protected paths. `policy.sensitiveFilesMode: 'deny'` turns hits into deny; `policy.sensitiveFilesGuard: false` disables the built-in guard; `policy.sensitiveFilesAllow` exempts specific paths/basenames.

Protected path categories:

| Category | Examples / rules |
|---|---|
| `dotenv` | `.env`, `.env.*`, `.envrc`, `.envrc.*`; safe suffixes `example/sample/template/dist/defaults` are allowed |
| `private-key` | `id_rsa`, `id_dsa`, `id_ecdsa`, `id_ed25519` |
| `key-material` | `*.pem`, `*.key`, `*.p12`, `*.pfx`, `*.jks`, `*.keystore`, `*.kdbx`, `*.keychain-db` |
| `netrc` / `git-credentials` | `.netrc`, `_netrc`, `.git-credentials` |
| `package-registry-token` | `.npmrc`, `.yarnrc`, `.yarnrc.yml`, `.pypirc`, `.terraformrc` |
| `database-password` / `password-file` | `.pgpass`, `.my.cnf`, `.htpasswd` |
| `cloud-credentials` | `.aws/credentials`, `.aws/config`, `.aws/sso/cache/*.json`, `.azure/accessTokens.json`, `.azure/msal_token_cache.json`, `gcloud/credentials.db`, `.config/gcloud/application_default_credentials.json`, `.config/gh/hosts.yml`, `.config/containers/auth.json`, `.terraform.d/credentials.tfrc.json`, `.s3cfg`, `.kube/config`, `.docker/config.json`, `.dockercfg` |
| `os-credential-store` | Windows `Microsoft/Credentials/*`, `Microsoft/Vault/*`, Linux `~/.local/share/keyrings/*` |
| `browser-credential-store` | Chrome `Login Data`, Firefox `logins.json`, `key4.db`, `cookies.sqlite` |
| `shell-history` | `.bash_history`, `.zsh_history`, `.python_history`, `ConsoleHost_history.txt` |
| `cli-credentials` | `.curlrc`, `.wgetrc` |
| `token-file` | `.vault-token` |
| `environment-variables` | Shell commands that dump the process environment (`printenv`, bare `env`, `Get-ChildItem/gci/Get-Item Env:`, `[Environment]::GetEnvironmentVariables()`, `export -p`, `declare -x`, bare `set`, whole-environment object dumps; `/proc/<pid>/environ` and `/proc/<pid>/cmdline` reads `process.env`/`Bun.env`/`Deno.env`/`os.environ`); reading a secret-named env var (`$env:NAME`, `${NAME}`, `%NAME%`, `Env:\NAME`, `process.env.NAME`, `os.environ[...]`, `os.getenv(...)`) when the name contains TOKEN/SECRET/KEY/APIKEY/PASSWORD/PASSWD/CREDENTIAL/AUTH/PRIVATE |
| `system-credential` | `/etc/shadow`, `/etc/gshadow`, `/etc/master.passwd`, `/etc/ssh/ssh_host_*_key`, `/run/secrets/*`, `/var/run/secrets/kubernetes.io/serviceaccount/token`, `C:\\Windows\\System32\\config\\SAM|SECURITY` |
| `local-service-socket` | `/var/run/docker.sock`, `/run/docker.sock`, `/run/containerd/containerd.sock`, `/var/run/podman/podman.sock`, `/run/crio/crio.sock` |
| `custom-sensitive` | User-defined `policy.sensitiveFilesExtraPaths` (literal path, basename, path suffix, or RegExp when constructed programmatically) |

Additional behavior:

- **Windows NTFS ADS**: basename/path classification strips the alternate-data-stream suffix so `.env::$DATA`, `.env:stream`, `id_rsa::$DATA`, `secrets.pem:stream`, `.aws\credentials::$DATA` cannot bypass; `.env.example::$DATA` stays allowed.
- **Delegation paths**: file tools, shell commands, helper scripts written by write/edit/apply_patch that reference credentials with content-access hints, and subagent/send_message/workflow free-text payloads are inspected.
- **Allow list**: `policy.sensitiveFilesAllow` entries match normalized path, basename, or raw basename; regex allow rules are possible when the engine is constructed programmatically.
- **Extra paths**: `policy.sensitiveFilesExtraPaths` (JSON config: strings; programmatic: strings or RegExp). Literal strings match exact normalized path, basename, or path suffix (e.g. `config/my-token.txt`); RegExp matches are also extracted token-wise from shell/helper/subagent text.

## Default configuration keys

| Key | Default | Meaning |
|---|---|---|
| `policy.ssrfGuard` | enabled | Built-in SSRF checks for fetch tools and shell guard |
| `policy.ssrfShellGuard` | `true` (unless explicitly false) | Shell-network SSRF guard |
| `policy.ssrfResolveDns` | config-dependent | Resolve hostnames and check every returned address |
| `policy.ssrfFailClosed` | `false` unless set | Fail closed on DNS/resolution errors |
| `policy.sensitiveFilesGuard` | `true` (unless explicitly false) | Built-in sensitive-file guard |
| `policy.sensitiveFilesMode` | `ask` | `ask` or `deny` |
| `policy.sensitiveFilesAllow` | `[]` | Allow-list entries exempted from sensitive-file guard |
| `policy.sensitiveFilesExtraPaths` | `[]` | Extra user-defined sensitive path strings/patterns |
| `policy.rules` | configured | Custom policy rules evaluated after built-ins |
| `policy.grantTtlMs` / `policy.grantUses` | configured | Approval grant TTL and use count |

## Audit, approvals and limitations

- Non-allow decisions are appended to `<dataDir>/policy/events.jsonl` with ruleId, category, callId, sessionId, argsDigest and reason.
- A grant/approval is explicit per tool call; `ask` is a human gate, not encryption or DLP. Approved reads still return content to the caller.
- Classification is name/path/token heuristics and does not read secret file contents (avoiding recursion). Renamed/encoded/unusual credential files may be missed; add `policy.sensitiveFilesExtraPaths` for custom locations.
- Encoded/obfuscated command detection is intentionally conservative; legitimate operations using PowerShell `-EncodedCommand` or decode-piped-to-shell are denied for agent shell tools. Use explicit files/scripts and normal commands instead.
- These guards are defense-in-depth, not a kernel sandbox; see [DESIGN.md](DESIGN.en.md) §9.7/§16 and [SECURITY.md](../SECURITY.md) for the threat model.

## Tests

- `tests/shell-ssrf-guard.test.js` (12 tests: URLs, IPv4/IPv6 obfuscation, DNS, heuristics, encoded payloads, encoded PowerShell/decoder-to-shell, plugin wiring)
- `tests/sensitive-file-guard.test.js` (4 tests)
- `tests/sensitive-file-guard-hardening.test.js` (38 tests: extended stores, extraPaths, OS credential stores, ADS, environment dumps, policy engine modes)
- Related ADRs: [0091](adr/0091-shell-network-ssrf-guard.md), [0092](adr/0092-sensitive-file-guard.md), [0096](adr/0096-sensitive-file-guard-hardening.md)

## Hardening coverage summary (as of 2026-12-26, ADR-0091/0096 addenda)

- **Credential stores**: `.envrc` variants, Vault token, pip/pip.ini, Cargo/RubyGems credentials, XDG/classic git credentials, Docker/Kube/gcloud/Azure/gh/containers/terraform stores, OS keyrings, browser credential DBs, `/etc/shadow`, SSH host keys, AD `ntds.dit`/`NTUSER.DAT`, `/etc/kubernetes/*.conf`, docker/containerd/podman/crio sockets, curlrc/wgetrc, shell history files, Windows NTFS ADS, `extraPaths`.
- **Env reads**: `$env:NAME`, `${NAME}`, `%NAME%`, `Env:\NAME`, `[Environment]::GetEnvironmentVariable()`, `process.env`/`Bun.env`/`Deno.env.get()`, `os.environ[...]/.get()`, bare `environ` and `environ as X`/`os as Y` aliases, bash `${!NAME}`, `declare -p NAME`, PowerShell `Get-Variable ... NAME`.
- **Whole-env dumps**: `printenv`, bare/absolute `env` (incl. `-0`/`--null`/`--`/`command env`), `Get-ChildItem Env:`, `export -p`, `declare -x`, bare `set`, `process.env`/`Deno.env.toObject()`, `os.environ.copy()/items()/keys()/values()`, `/proc/<pid>/environ|cmdline`.
- **Helpers/delegation**: curl/wget `@file`, tar/zip/unzip/zcat/dd/7za/Expand-Archive, base64/scp/rsync/grep/awk/sed, .NET `ReadAllText/ReadAllBytes`, Ruby `File.read`, Java `Files.read` referencing secret files in written code or subagent/send_message/workflow text hit approval; shell payload keys `command/code/input/script/array` share one extraction path.
- **Shell SSRF**: scheme-less obfuscated IPv4/IPv6 (decimal/hex/octal/short/zone/userinfo/`--resolve`/`--connect-to`), DB/container/git network clients reaching loopback/private, encoded command detection.
- Tests: `shell-ssrf-guard` 12 + `sensitive-file-guard` 4 + `sensitive-file-guard-hardening` 38 = 54 guard cases (full suite 409 tests, check 206 modules).
