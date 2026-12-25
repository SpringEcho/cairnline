// SPDX-License-Identifier: MIT
// Built-in sensitive-file guard (ADR-0092): credential-like files (.env,
// private keys, cloud credentials) require explicit approval (default 'ask')
// before file tools or shell commands touch them. This is the policy-level
// counterpart to the shell-network SSRF guard: a harness that claims to guard
// secrets must not let `read .env` or `Get-Content .env | Set-Content out.txt`
// bypass it silently.

import { shellCommandFromArgs } from './shell-ssrf.js'

const SAFE_DOTENV_SUFFIXES = new Set(['example', 'sample', 'template', 'dist', 'defaults'])

const SENSITIVE_EXACT = [
  { name: 'id_rsa', category: 'private-key' }, { name: 'id_dsa', category: 'private-key' },
  { name: 'id_ecdsa', category: 'private-key' }, { name: 'id_ed25519', category: 'private-key' },
  { name: '.netrc', category: 'netrc' }, { name: '_netrc', category: 'netrc' },
  { name: '.envrc', category: 'dotenv' }, { name: '.vault-token', category: 'token-file' },
  { name: '.curlrc', category: 'cli-credentials' }, { name: '.wgetrc', category: 'cli-credentials' },
  { name: '.bash_history', category: 'shell-history' }, { name: '.zsh_history', category: 'shell-history' },
  { name: '.python_history', category: 'shell-history' }, { name: 'consolehost_history.txt', category: 'shell-history' },
  { name: '.git-credentials', category: 'git-credentials' }, { name: '.pypirc', category: 'package-registry-token' },
  { name: '.npmrc', category: 'package-registry-token' }, { name: '.yarnrc', category: 'package-registry-token' }, { name: '.yarnrc.yml', category: 'package-registry-token' },
  { name: '.terraformrc', category: 'package-registry-token' }, { name: '.pgpass', category: 'database-password' }, { name: '.my.cnf', category: 'database-password' },
  { name: '.s3cfg', category: 'cloud-credentials' },
  { name: '.htpasswd', category: 'password-file' }, { name: '.dockercfg', category: 'registry-credentials' },
  { name: 'login data', category: 'browser-credential-store' }, { name: 'logins.json', category: 'browser-credential-store' },
  { name: 'cookies.sqlite', category: 'browser-credential-store' }, { name: 'key4.db', category: 'browser-credential-store' },
]
const SENSITIVE_SUFFIXES = ['.pem', '.key', '.p12', '.pfx', '.jks', '.keystore', '.kdbx', '.keychain-db']
const SENSITIVE_PATH_SEGMENTS = [
  /(?:^|\/)\.aws\/credentials$/, /(?:^|\/)\.aws\/config$/, /(?:^|\/)\.docker\/config\.json$/, /(?:^|\/)\.kube\/config$/, /(?:^|\/)gcloud\/credentials\.db$/,
  /(?:^|\/)\.aws\/sso\/cache\/[^/]+\.json$/, /(?:^|\/)\.azure\/accesstokens\.json$/, /(?:^|\/)\.azure\/msal_token_cache\.json$/,
  /(?:^|\/)\.config\/gcloud\/application_default_credentials\.json$/, /(?:^|\/)\.config\/gh\/hosts\.yml$/,
  /(?:^|\/)\.terraform\.d\/credentials\.tfrc\.json$/, /(?:^|\/)\.config\/containers\/auth\.json$/,
  /(?:^|\/)etc\/kubernetes\/(?:admin|controller-manager|scheduler|kubelet)\.conf$/,
]
const SENSITIVE_REGISTRY_CONFIGS = [/(?:^|\/)\.config\/pip\/pip\.conf$/, /(?:^|\/)pip\/pip\.ini$/, /(?:^|\/)\.cargo\/credentials(?:\.toml)?$/, /(?:^|\/)\.gem\/credentials$/, /(?:^|\/)\.config\/git\/credentials$/]
// OS credential stores (Windows Credential Manager / Vault, Linux keyrings).
const SENSITIVE_CREDENTIAL_STORES = [
  /(?:^|\/)microsoft\/credentials\/[^/]+$/, /(?:^|\/)microsoft\/vault\/[^/]+$/,
  /(?:^|\/)\.local\/share\/keyrings\/[^/]+$/,
]
// Linux exposes every process's environment (including tokens) as a file.
const SENSITIVE_ENV_FILES = [/(?:^|\/)proc\/(?:self|\d+|[^/]+)\/(?:environ|cmdline)$/]
// System / runtime credential stores (shadow databases, SSH host keys, Docker
// secrets, Kubernetes service-account token).
const SENSITIVE_SYSTEM_CREDENTIALS = [
  /(?:^|\/)etc\/(?:shadow|gshadow|master\.passwd)$/, /(?:^|\/)etc\/ssh\/ssh_host_[^/]+_key$/,
  /(?:^|\/)run\/secrets\/[^/]+$/, /(?:^|\/)var\/run\/secrets\/kubernetes\.io\/serviceaccount\/token$/,
  /(?:^|\/)windows\/system32\/config\/(?:sam|security)$/,
  /(?:^|\/)ntds\.dit$/, /(?:^|\/)ntuser\.dat$/,
]
// Local container-runtime sockets grant host-level control when reachable.
const SENSITIVE_LOCAL_SOCKETS = [/(?:^|\/)(?:var\/)?run\/(?:[^/]+\/)?(?:docker|containerd|podman|crio)\.sock$/]

/** @param {string} p */
export function normalizePolicyPath(p) {
  return String(p ?? '').trim().replace(/\\/g, '/').replace(/^['"`]+|['"`]+$/g, '')
}
/** @param {string} p */
export function baseName(p) { const n = normalizePolicyPath(p); const i = n.lastIndexOf('/'); return (i >= 0 ? n.slice(i + 1) : n).toLowerCase() }

/**
 * @param {unknown} p
 * @param {{allow?: Array<string|RegExp>}} [options]
 * @returns {{path:string, category:string}|null}
 */
export function classifySensitivePath(p, options = {}) {
  if (typeof p !== 'string' || !p.trim()) return null
  const norm = normalizePolicyPath(p); const rawBase = baseName(p)
  // Windows NTFS alternate data streams (".env::$DATA", ".env:stream") refer
  // to the same file; classify on the base name before the ADS separator so a
  // stream suffix cannot bypass the guard.
  const base = rawBase.includes(':') ? rawBase.slice(0, rawBase.indexOf(':')) : rawBase
  if (!base) return null
  const slash = norm.lastIndexOf('/')
  const classifyNorm = ((slash >= 0 ? norm.slice(0, slash + 1) : '') + base).toLowerCase()
  const allow = Array.isArray(options.allow) ? options.allow : []
  for (const rule of allow) {
    try {
      if (rule instanceof RegExp) { rule.lastIndex = 0; if (rule.test(norm)) return null }
      else if (typeof rule === 'string' && (norm === normalizePolicyPath(rule) || base === rule.toLowerCase() || rawBase === rule.toLowerCase())) return null
    } catch { /* ignore bad allow rule */ }
  }
  if (base === '.env' || base === '.envrc' || base.startsWith('.env.') || base.startsWith('.envrc.')) {
    const suffix = base === '.env' || base === '.envrc' ? '' : base.startsWith('.env.') ? base.slice('.env.'.length) : base.slice('.envrc.'.length)
    if (suffix && SAFE_DOTENV_SUFFIXES.has(suffix)) return null
    return { path: p, category: 'dotenv' }
  }
  for (const e of SENSITIVE_EXACT) if (base === e.name) return { path: p, category: e.category }
  for (const suffix of SENSITIVE_SUFFIXES) if (base.endsWith(suffix)) return { path: p, category: 'key-material' }
  for (const re of SENSITIVE_PATH_SEGMENTS) if (re.test(classifyNorm)) return { path: p, category: 'cloud-credentials' }
  for (const re of SENSITIVE_CREDENTIAL_STORES) if (re.test(classifyNorm)) return { path: p, category: 'os-credential-store' }
  for (const re of SENSITIVE_ENV_FILES) if (re.test(classifyNorm)) return { path: p, category: 'environment-variables' }
  for (const re of SENSITIVE_SYSTEM_CREDENTIALS) if (re.test(classifyNorm)) return { path: p, category: 'system-credential' }
  for (const re of SENSITIVE_LOCAL_SOCKETS) if (re.test(classifyNorm)) return { path: p, category: 'local-service-socket' }
  for (const re of SENSITIVE_REGISTRY_CONFIGS) if (re.test(classifyNorm)) return { path: p, category: 'package-registry-token' }
  const extraPaths = Array.isArray(options.extraPaths) ? options.extraPaths : []
  for (const rule of extraPaths) {
    try {
      if (rule instanceof RegExp) { rule.lastIndex = 0; const a = rule.test(norm); rule.lastIndex = 0; const b = rule.test(classifyNorm); if (a || b) return { path: p, category: 'custom-sensitive' } }
      else if (typeof rule === 'string') {
        const r = normalizePolicyPath(rule).toLowerCase(); const n = norm.toLowerCase()
        if (r && (n === r || base === r || n.endsWith('/' + r))) return { path: p, category: 'custom-sensitive' }
      }
    } catch { /* ignore bad extra rule */ }
  }
  return null
}

const FILE_ARG_KEYS = ['file_path', 'filePath', 'path', 'target_file', 'targetFile', 'file', 'filename', 'notebook_path']
const PATCH_KEYS = ['patch', 'input', 'text', 'diff']
const SHELL_CONTENT_HINTS = /(?:\b(?:cat|type|more|less|head|tail|Get-Content|gc|Select-String|sls|findstr|grep|rg|Copy-Item|copy|cp|Move-Item|mv|Set-Content|Add-Content|Out-File|tee|Expand-Archive|Compress-Archive|tar|zip)\b|ReadAllText|ReadAllBytes|readFile|Get-ChildItem|dir\b|ls\b|\bgci\b)/i
const SHELL_TOKEN_RE = /(?:^|[\s'"`(=,;|&<>@])((?:[A-Za-z]:)?[^\s'"`<>|;,]*?(?:\.env(?:\.[A-Za-z0-9_-]+)?|\.envrc(?:\.[A-Za-z0-9_-]+)?|\.vault-token|\.curlrc|\.wgetrc|\.bash_history|\.zsh_history|\.python_history|consolehost_history\.txt|\.config[\\/]pip[\\/]pip\.conf|pip[\\/]pip\.ini|\.cargo[\\/]credentials(?:\.toml)?|\.gem[\\/]credentials|\.config[\\/]git[\\/]credentials|id_(?:rsa|dsa|ecdsa|ed25519)|\.netrc|_netrc|\.git-credentials|\.pypirc|\.npmrc|\.yarnrc(?:\.yml)?|\.terraformrc|\.my\.cnf|\.s3cfg|\.pgpass|\.htpasswd|\.dockercfg|\.aws[\\/](?:credentials|config)|\.aws[\\/]sso[\\/]cache[\\/][^\s\\/]+\.json|\.docker[\\/]config\.json|\.kube[\\/]config|\.config[\\/]containers[\\/]auth\.json|gcloud[\\/]credentials\.db|\.azure[\\/](?:accessTokens|msal_token_cache)\.json|\.config[\\/]gcloud[\\/]application_default_credentials\.json|\.config[\\/]gh[\\/]hosts\.yml|\.terraform\.d[\\/]credentials\.tfrc\.json|microsoft[\\/](?:credentials|vault)[\\/][^\s\\/]+|\.local[\\/]share[\\/]keyrings[\\/][^\s\\/]+|proc[\\/](?:self|\d+|[^\s\\/]+)[\\/](?:environ|cmdline)|etc[\\/](?:shadow|gshadow|master\.passwd)|etc[\\/]ssh[\\/]ssh_host_[^\s\\/]+_key|etc[\\/]kubernetes[\\/](?:admin|controller-manager|scheduler|kubelet)\.conf|run[\\/]secrets[\\/][^\s\\/]+|var[\\/]run[\\/]secrets[\\/]kubernetes\.io[\\/]serviceaccount[\\/]token|windows[\\/]system32[\\/]config[\\/](?:sam|security)|ntds\.dit|ntuser\.dat|(?:var[\\/])?run[\\/](?:[^\s\\/]+[\\/])?(?:docker|containerd|podman|crio)\.sock|\.(?:pem|key|p12|pfx|jks|keystore|kdbx|keychain-db))(?::[^\s'"`),;|&<>]*)?)(?=$|[\s'"`),;|&<>])/gi
// Browser credential stores often live under paths containing spaces
// ("Login Data", "Key4.db", ...); match the whole quoted/unquoted path token.
const SHELL_SPACE_PATH_RE = /(?:^|[\s'"`(=,;|&<>])((?:[A-Za-z]:)?[^'"`<>|;,]*?(?:[\\/]login data|[\\/]logins\.json|[\\/]cookies\.sqlite|[\\/]key4\.db|[\\/]login\.keychain-db))(?=$|[\s'"`),;|&<>])/gi
const FILE_TOOLS = new Set(['read', 'write', 'edit', 'apply_patch', 'grep'])
const SHELL_TOOLS = new Set(['pwsh', 'powershell', 'bash', 'sh', 'zsh', 'fish', 'cmd', 'cmd.exe', 'shell', 'terminal', 'run_command', 'exec_command', 'execute_command'])
// Tools whose free-text payload can delegate/encode a credential read (helper
// scripts written then executed, subagent prompts, messages to other agents).
const MESSAGE_TOOLS = new Set(['subagent', 'subagent_fork', 'send_message', 'workflow'])
const ACCESS_HINT_RE = /(?:readFile|readFileSync|Get-Content|Set-Content|Add-Content|Out-File|Select-String|\bcat\b|\btype\b|Copy-Item|\bcopy\b|\bcp\b|\bnode\b|\bimport\b|require\(|\bfs\.|open\(|\.Content\b|StreamReader|ReadAllText|ReadAllBytes|WriteAllText|WriteAllBytes|\bFile\.(?:read|readlines|open)|\bFiles\.read|\bcurl\b|\bwget\b|Invoke-WebRequest|\biwr\b|\birm\b|\bfetch\s*\(|\bhttps?\.|child_process|\bexecSync\b|\bspawn\b|\btar\b|\bzip\b|\b7z\b|\b7za\b|\bgzip\b|Compress-Archive|Expand-Archive|\bunzip\b|\bgunzip\b|\bzcat\b|\bdd\b|\bbase64\b|\bscp\b|\brsync\b|\bgrep\b|\bawk\b|\bsed\b)/i
// Dumping the whole process environment can expose tokens/secrets without
// touching a credential file; route it to the same approval gate.
const ENV_DUMP_RE = /(?:\bprintenv\b|\bGet-(?:ChildItem|Item)\b[^\n]*\bEnv:|(?:^|[;|&\n]\s*)(?:gci|dir|ls)\b[^\n]*\bEnv:|\[(?:System\.)?Environment\]::GetEnvironmentVariables\b|\bexport\s+-p\b|\bdeclare\s+-x\b|(?:^|[;|&\n]\s*)(?:command\s+)?(?:[^\s'"]*\/)?(?:env\s*(?=$|[|&>])|env\s+(?:-0|--null)(?:\s|$|[|&>])|env\s+--\s*(?=$|[|&>])|set\s*(?:$|[|&>]))|\bcmd(?:\.exe)?\s+(?:\/[a-z]+\s+)*\/[ck]\s+["']?set\b|\b(?:process|Bun|Deno)\.env(?!\s*(?:\.|\[))|\bDeno\.env\s*\.\s*toObject\s*\(|\bos\.environ\b(?!\s*[.\[])|os\.environ\s*\.\s*(?:copy|items|keys|values)\s*\(|(?<![\w.])environ\s*(?=[),}])|(?<![\w.])environ\s*\.\s*(?:copy|items|keys|values)\s*\()/i
const CODE_FILE_RE = /\.(?:mjs|cjs|js|jsx|ts|tsx|py|rb|go|sh|bash|zsh|ps1|bat|cmd)$/i
// Reading a single secret-looking environment variable is another exfil path
// that never touches a credential file. Names are split on '_' so KEYBOARD_
// LAYOUT does not match KEY, while API_KEY / AWS_SECRET_ACCESS_KEY do.
const ENV_READ_RES = [
  /\$env:([A-Za-z_][A-Za-z0-9_]*)/gi,
  /\$\{env:([A-Za-z_][A-Za-z0-9_]*)\}/gi,
  /\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?/g,
  /%([A-Za-z_][A-Za-z0-9_]*)%/g,
  /\b(?:process|Bun|Deno)\.env\.([A-Za-z_][A-Za-z0-9_]*)/g,
  /\b(?:process|Bun|Deno)\.env\[\s*['"]([A-Za-z_][A-Za-z0-9_]*)['"]\s*\]/g,
  /\bos\.environ(?:\.get)?\s*\(\s*['"]([A-Za-z_][A-Za-z0-9_]*)['"]/g,
  /\bos\.getenv\s*\(\s*['"]([A-Za-z_][A-Za-z0-9_]*)['"]/g,
  /\bos\.environ\[\s*['"]([A-Za-z_][A-Za-z0-9_]*)['"]\s*\]/g,
  /\bGetEnvironmentVariable\s*\(\s*['"]([A-Za-z_][A-Za-z0-9_]*)['"]/gi,
  /\$\{!([A-Za-z_][A-Za-z0-9_]*)\}/g,
  /(?<![\w.])environ\.get\s*\(\s*['"]([A-Za-z_][A-Za-z0-9_]*)['"]/g,
  /(?<![\w.])environ\[\s*['"]([A-Za-z_][A-Za-z0-9_]*)['"]\s*\]/g,
  /\bDeno\.env\.get\s*\(\s*['"]([A-Za-z_][A-Za-z0-9_]*)['"]/g,
  /(?:^|[\s"'`(=,;&|])!([A-Za-z_][A-Za-z0-9_]*)!/g,
]
const SECRET_ENV_TOKENS = new Set(['TOKEN', 'SECRET', 'KEY', 'APIKEY', 'PASSWORD', 'PASSWD', 'CREDENTIAL', 'CREDENTIALS', 'AUTH', 'PRIVATE'])
const isSecretEnvName = (name) => String(name).toUpperCase().split('_').some((part) => SECRET_ENV_TOKENS.has(part))

/**
 * Inspect a tool call for sensitive-file access. Returns matched targets.
 * @param {string} tool
 * @param {unknown} args
 * @param {{allow?: Array<string|RegExp>}} [options]
 * @returns {Array<{path:string, category:string}>}
 */
export function findSensitiveFileAccess(tool, args, options = {}) {
  const a = args && typeof args === 'object' ? /** @type {any} */ (args) : {}
  const hits = []; const seen = new Set()
  // curl/wget upload `@path` and inline `key=path` tokens (e.g. dd if=.env,
  // curl --data-binary @.env) carry a file reference after a sigil; classify
  // the inner path as well as the raw token.
  const classifyToken = (tok) => {
    if (typeof tok !== 'string') return null
    const variants = [tok]
    if (tok.startsWith('@')) variants.push(tok.slice(1))
    const eq = tok.lastIndexOf('=')
    if (eq >= 0 && eq < tok.length - 1) { let v = tok.slice(eq + 1); if (v.startsWith('@')) v = v.slice(1); variants.push(v) }
    for (const v of variants) { const c = classifySensitivePath(v, options); if (c) return c }
    return null
  }
  const add = (p) => {
    if (typeof p !== 'string') return
    const c = classifyToken(p)
    if (c && !seen.has(c.path + '\u0000' + c.category)) { seen.add(c.path + '\u0000' + c.category); hits.push(c) }
  }
  const addExtras = (text) => {
    const s = String(text ?? '')
    const extraPaths = Array.isArray(options.extraPaths) ? options.extraPaths : []
    const tokens = s.split(/[\s'"`()\[\]{};,<>|]+/).filter(Boolean)
    for (const rule of extraPaths) {
      try {
        if (rule instanceof RegExp) {
          for (const tok of tokens) { rule.lastIndex = 0; const m = rule.exec(tok); if (m) add(m[0] || tok) }
        } else if (typeof rule === 'string' && normalizePolicyPath(rule) && s.toLowerCase().includes(normalizePolicyPath(rule).toLowerCase())) add(rule)
      } catch { /* ignore bad extra rule */ }
    }
  }
  const addMentions = (text) => { const s = String(text ?? ''); for (const m of s.matchAll(SHELL_TOKEN_RE)) add(m[1]); for (const m of s.matchAll(SHELL_SPACE_PATH_RE)) add(m[1]); addExtras(s) }
  const addEnvReads = (text) => {
    const s = String(text ?? '')
    for (const re of ENV_READ_RES) {
      for (const m of s.matchAll(re)) {
        const name = m[1]; if (!isSecretEnvName(name)) continue
        const p = `environment variable ${name}`; if (!seen.has(p + '\u0000environment-variables')) { seen.add(p + '\u0000environment-variables'); hits.push({ path: p, category: 'environment-variables' }) }
      }
    }
    // PowerShell provider drive syntax reads a variable without $env: prefix,
    // e.g. Get-Content Env:\OPENAI_API_KEY or Env:/OPENAI_API_KEY.
    for (const m of s.matchAll(/\bEnv:[\\/]?([A-Za-z_][A-Za-z0-9_]*)\b/gi)) {
      const name = m[1]; if (!isSecretEnvName(name)) continue
      const p = `environment variable ${name}`; if (!seen.has(p + '\u0000environment-variables')) { seen.add(p + '\u0000environment-variables'); hits.push({ path: p, category: 'environment-variables' }) }
    }
    // bash `declare -p NAME` and PowerShell `Get-Variable ... NAME` read
    // individual variables; flag only secret-named identifiers in that clause.
    for (const clause of s.matchAll(/\b(?:declare\s+-p|Get-Variable)\b[^\n|;&]*/gi)) {
      for (const id of clause[0].matchAll(/\b([A-Za-z_][A-Za-z0-9_]*)\b/g)) {
        const name = id[1]; if (!isSecretEnvName(name)) continue
        const p = `environment variable ${name}`; if (!seen.has(p + '\u0000environment-variables')) { seen.add(p + '\u0000environment-variables'); hits.push({ path: p, category: 'environment-variables' }) }
      }
    }
    const noteVar = (name) => { if (!isSecretEnvName(name)) return; const p = `environment variable ${name}`; if (!seen.has(p + '\u0000environment-variables')) { seen.add(p + '\u0000environment-variables'); hits.push({ path: p, category: 'environment-variables' }) } }
    const noteDump = () => { if (!seen.has('process environment\u0000environment-variables')) { seen.add('process environment\u0000environment-variables'); hits.push({ path: 'process environment', category: 'environment-variables' }) } }
    const escapeRe = (v) => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const scanOsEnvironAlias = (alias) => {
      const id = escapeRe(alias)
      const base = `(?<![\\w.])${id}\\.environ`
      for (const source of [`${base}\\.get\\s*\\(\\s*['"]([A-Za-z_][A-Za-z0-9_]*)['"]`, `${base}\\[\\s*['"]([A-Za-z_][A-Za-z0-9_]*)['"]\\s*\\]`]) {
        for (const m of s.matchAll(new RegExp(source, 'g'))) noteVar(m[1])
      }
      if (new RegExp(`${base}\\b(?!\\s*(?:\\.|\\[))`).test(s) || new RegExp(`${base}\\s*\\.\\s*(?:copy|items|keys|values)\\s*\\(`).test(s)) noteDump()
    }
    const scanImportedEnvironAlias = (alias) => {
      const id = escapeRe(alias)
      for (const source of [`${id}\\.get\\s*\\(\\s*['"]([A-Za-z_][A-Za-z0-9_]*)['"]`, `${id}\\[\\s*['"]([A-Za-z_][A-Za-z0-9_]*)['"]\\s*\\]`]) {
        for (const m of s.matchAll(new RegExp(source, 'g'))) noteVar(m[1])
      }
      const base = `(?<![\\w.])${id}`
      if (new RegExp(`${base}\\s*(?=[),}])`).test(s) || new RegExp(`${base}\\s*\\.\\s*(?:copy|items|keys|values)\\s*\\(`).test(s)) noteDump()
    }
    // Python import aliases: `from os import environ as env; env['SECRET']`
    // and `import os as o; o.environ.get('SECRET')` / dict(o.environ).
    for (const m of s.matchAll(/\bfrom\s+os\s+import\s+environ\s+as\s+([A-Za-z_][A-Za-z0-9_]*)/g)) scanImportedEnvironAlias(m[1])
    for (const m of s.matchAll(/\bimport\s+os\s+as\s+([A-Za-z_][A-Za-z0-9_]*)/g)) scanOsEnvironAlias(m[1])
  }
  const addEnvDumpText = (text) => {
    const s = String(text ?? '')
    if (ENV_DUMP_RE.test(s) && !seen.has('process environment\u0000environment-variables')) { seen.add('process environment\u0000environment-variables'); hits.push({ path: 'process environment', category: 'environment-variables' }) }
  }
  if (FILE_TOOLS.has(tool)) {
    for (const key of FILE_ARG_KEYS) { if (typeof a[key] === 'string') add(a[key]) }
    // Writing a helper script/config that mentions a credential file (e.g. a
    // node/PowerShell script reading `.env`) is a delegation path around a
    // command-string-only guard: route it to approval as well.
    if (tool === 'write' || tool === 'edit' || tool === 'apply_patch') {
      for (const key of ['content', 'new_string', 'newText', 'patch', 'input', 'text']) {
        const value = a[key]
        if (typeof value === 'string') {
          if (ACCESS_HINT_RE.test(value)) addMentions(value)
          addEnvReads(value)
          const targetPath = FILE_ARG_KEYS.map((k) => a[k]).find((v) => typeof v === 'string') || ''
          if (CODE_FILE_RE.test(targetPath) || (tool === 'apply_patch' && /\b(?:function|const|let|return|import|=>)\b/.test(value))) addEnvDumpText(value)
        }
      }
    }
    if (tool === 'apply_patch') {
      for (const key of PATCH_KEYS) {
        if (typeof a[key] !== 'string') continue
        for (const line of a[key].split(/\r?\n/)) {
          const m = line.match(/^\*\*\* (?:Add|Update|Delete|Move to) File:\s*(.+?)\s*$/); if (m) add(m[1])
          const m2 = line.match(/^\+\+\+ b\/(.+?)\s*$/); if (m2) add(m2[1])
        }
      }
    }
  } else if (SHELL_TOOLS.has(tool)) {
    // Reuse the same argument extraction as the shell SSRF guard so alternate
    // shell payload keys (code/input/script/array command) cannot bypass the
    // sensitive-file guard while still reaching the shell.
    const cmd = shellCommandFromArgs(a)
    if (cmd) {
      const mentions = []
      for (const m of cmd.matchAll(SHELL_TOKEN_RE)) { const c = classifyToken(m[1]); if (c) mentions.push(c) }
      for (const m of cmd.matchAll(SHELL_SPACE_PATH_RE)) { const c = classifyToken(m[1]); if (c) mentions.push(c) }
      addExtras(cmd)
      addEnvDumpText(cmd)
      addEnvReads(cmd)
      // Touching a credential file from a shell command is suspicious; if the
      // command also performs content/copy/delete operations, treat it as access.
      // Even without a content hint an exact `.env`-style token is still routed
      // to approval (default 'ask'), never silently allowed.
      if (mentions.length) for (const c of mentions) if (!seen.has(c.path + '\u0000' + c.category)) { seen.add(c.path + '\u0000' + c.category); hits.push(c) }
      void SHELL_CONTENT_HINTS
    }
  } else if (MESSAGE_TOOLS.has(tool)) {
    for (const value of Object.values(a)) {
      if (typeof value === 'string') { addMentions(value); addEnvReads(value); addEnvDumpText(value) }
      else if (Array.isArray(value)) for (const item of value) if (typeof item === 'string') { addMentions(item); addEnvReads(item); addEnvDumpText(item) }
    }
  }
  return hits
}
