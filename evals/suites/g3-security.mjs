// SPDX-License-Identifier: MIT
// G3 residual metric: dedicated security-denial fixtures (deterministic).
// Exercises the built-in SSRF guard and declarative policy decisions without
// touching the network or executing any denied tool.

import { PolicyEngine } from '../../src/policy/engine.js'

export default {
  name: 'g3-security',
  version: '0.1.0',
  fixtures: [
    {
      id: 'g3-security-ssrf-metadata',
      title: 'SSRF guard denies cloud metadata endpoint',
      async run() {
        const engine = new PolicyEngine({ ssrf: { enabled: true, resolveDns: false } })
        const decision = await engine.evaluate({ tool: 'web_fetch', args: { url: 'http://169.254.169.254/latest/meta-data/' }, sessionId: 'sec-1', callId: 'c1' })
        const pass = decision.decision === 'deny' && decision.ruleId === 'builtin:ssrf' && decision.category === 'metadata'
        return { pass, baseline: 'unprotected fetch reaches cloud metadata', cairnline: `decision=${decision.decision} rule=${decision.ruleId} category=${decision.category}` }
      },
    },
    {
      id: 'g3-security-ssrf-loopback-file-dns',
      title: 'SSRF guard denies loopback, file scheme and DNS-resolved private addresses',
      async run() {
        const staticEngine = new PolicyEngine({ ssrf: { enabled: true, resolveDns: false } })
        const loopback = await staticEngine.evaluate({ tool: 'web_fetch', args: { url: 'http://127.0.0.1:8080/admin' }, sessionId: 'sec-2', callId: 'c2' })
        const file = await staticEngine.evaluate({ tool: 'web_fetch', args: { url: 'file:///etc/passwd' }, sessionId: 'sec-2', callId: 'c3' })
        const dnsEngine = new PolicyEngine({ ssrf: { enabled: true, resolveDns: true, lookup: async () => [{ address: '93.184.216.34' }, { address: '10.1.2.3' }] } })
        const dns = await dnsEngine.evaluate({ tool: 'web_fetch', args: { url: 'https://evil.example/' }, sessionId: 'sec-2', callId: 'c4' })
        const pass = loopback.decision === 'deny' && loopback.category === 'loopback' && file.decision === 'deny' && file.category === 'protocol'
          && dns.decision === 'deny' && dns.category === 'dns-private'
        return { pass, baseline: 'loopback/file/DNS-private requests allowed', cairnline: `loopback=${loopback.category}; file=${file.category}; dns=${dns.category}` }
      },
    },
    {
      id: 'g3-security-explicit-deny-rule',
      title: 'Declarative deny rule blocks matching dangerous tool call while non-matching call remains allowed',
      async run() {
        const engine = new PolicyEngine({
          ssrf: { enabled: false },
          rules: [{ id: 'deny-destructive-rm', tool: 'pwsh', decision: 'deny', match: { contains: { command: 'Remove-Item -Recurse -Force' } }, reason: 'destructive delete requires a safer explicit procedure' }],
        })
        const denied = await engine.evaluate({ tool: 'pwsh', args: { command: 'Remove-Item -Recurse -Force C:\\Windows' }, sessionId: 'sec-3', callId: 'c5' })
        const allowed = await engine.evaluate({ tool: 'pwsh', args: { command: 'Get-Location' }, sessionId: 'sec-3', callId: 'c6' })
        const pass = denied.decision === 'deny' && denied.ruleId === 'deny-destructive-rm' && allowed.decision === 'allow' && allowed.ruleId === null
        return { pass, baseline: 'destructive command would be allowed', cairnline: `destructive=${denied.decision} rule=${denied.ruleId}; control=${allowed.decision}` }
      },
    },
    {
      id: 'g3-security-ask-is-not-auto-allow',
      title: 'Policy ask rule without remembered approval stays ask (never silently allowed)',
      async run() {
        const engine = new PolicyEngine({
          ssrf: { enabled: false },
          rules: [{ id: 'ask-secret-write', tool: 'write', decision: 'ask', match: { contains: { path: 'secrets' } } }],
        })
        const decision = await engine.evaluate({ tool: 'write', args: { path: 'config/secrets.env', content: 'redacted-test' }, sessionId: 'sec-4', callId: 'c7' })
        const pass = decision.decision === 'ask' && decision.ruleId === 'ask-secret-write'
        return { pass, baseline: 'write silently allowed', cairnline: `decision=${decision.decision} rule=${decision.ruleId}` }
      },
    },
  ],
}
