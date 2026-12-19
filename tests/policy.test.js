// SPDX-License-Identifier: MIT
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { checkUrlStatic, checkUrl, classifyIp, expandIPv6 } from '../src/policy/ssrf.js'
import { PolicyEngine, ruleMatches } from '../src/policy/engine.js'
import { GrantStore } from '../src/policy/grants.js'
import { JsonlLog } from '../src/core/jsonl-log.js'
import { argsDigest } from '../src/core/util.js'

test('SSRF static guard blocks private, loopback, link-local, metadata and non-HTTP URLs', () => {
  const cases = {
    'http://127.0.0.1/': 'loopback', 'http://localhost:8080/admin': 'local-hostname', 'http://[::1]/': 'loopback',
    'http://10.0.0.5/': 'private', 'http://172.16.0.1/': 'private', 'http://172.31.255.255/': 'private',
    'http://192.168.1.1/': 'private', 'http://169.254.169.254/latest/meta-data/': 'metadata',
    'http://metadata.google.internal/': 'local-hostname', 'http://[::ffff:127.0.0.1]/': 'loopback',
    'http://[::ffff:169.254.169.254]/': 'metadata', 'http://[fd00::1]/': 'unique-local', 'http://[fe80::1]/': 'link-local',
    'http://2130706433/': 'loopback', 'http://0x7f000001/': 'loopback', 'http://0177.0.0.1/': 'loopback',
    'http://0.0.0.0/': 'unspecified', 'http://100.64.1.1/': 'shared', 'http://100.100.100.200/': 'metadata',
    'http://192.0.2.1/': 'documentation', 'http://198.18.0.1/': 'benchmark', 'http://224.0.0.1/': 'multicast',
    'file:///etc/passwd': 'protocol', 'ftp://example.com/x': 'protocol', 'http://[64:ff9b::7f00:1]/': 'nat64-loopback',
    'http://[2002:7f00:1::]/': '6to4-loopback', 'http://service.internal/': 'internal-hostname', 'http://printer.local/': 'internal-hostname',
    'not a url': 'invalid-url',
  }
  for (const [url, category] of Object.entries(cases)) {
    const result = checkUrlStatic(url)
    assert.equal(result.verdict, 'deny', `expected deny for ${url}`)
    assert.equal(result.category, category, `category for ${url}`)
  }
})

test('SSRF static guard allows public URLs and not confused by userinfo', () => {
  for (const url of ['https://example.com/', 'http://example.com:8080/a?b=c', 'https://[2606:4700:4700::1111]/', 'https://sub.example.org./x']) {
    assert.equal(checkUrlStatic(url).verdict, 'allow', url)
  }
  // userinfo cannot mask a private host
  const trick = checkUrlStatic('http://example.com@127.0.0.1/admin')
  assert.equal(trick.verdict, 'deny')
  assert.equal(trick.hostname, '127.0.0.1')
  // public-looking userinfo is fine; hostname decides
  assert.equal(checkUrlStatic('http://127.0.0.1@example.com/').verdict, 'allow')
})

test('IPv6 expansion handles compression, embedded IPv4 and zone ids', () => {
  assert.deepEqual(expandIPv6('::1'), [0, 0, 0, 0, 0, 0, 0, 1])
  assert.deepEqual(expandIPv6('::ffff:127.0.0.1'), [0, 0, 0, 0, 0, 0xffff, 0x7f00, 1])
  assert.equal(expandIPv6('fe80::1%eth0')[0], 0xfe80)
  assert.equal(expandIPv6('not-ipv6'), null)
  assert.equal(classifyIp('2606:4700:4700::1111').blocked, false)
  assert.equal(classifyIp('8.8.8.8').blocked, false)
})

test('DNS lookup checks every resolved address and supports fail-closed', async () => {
  const internal = await checkUrl('https://evil.example/', { lookup: async () => [{ address: '93.184.216.34' }, { address: '10.1.2.3' }] })
  assert.equal(internal.verdict, 'deny')
  assert.equal(internal.category, 'dns-private')
  const publicOnly = await checkUrl('https://example.com/', { lookup: async () => [{ address: '93.184.216.34' }] })
  assert.equal(publicOnly.verdict, 'allow')
  assert.deepEqual(publicOnly.resolved, ['93.184.216.34'])
  const noDns = await checkUrl('https://example.com/', { lookup: async () => { throw new Error('ENOTFOUND') }, failClosed: false })
  assert.equal(noDns.verdict, 'allow')
  assert.match(noDns.dnsError, /ENOTFOUND/)
  const closed = await checkUrl('https://example.com/', { lookup: async () => { throw new Error('ENOTFOUND') }, failClosed: true })
  assert.equal(closed.verdict, 'deny')
  // literal IPs skip DNS
  assert.equal((await checkUrl('http://127.0.0.1/', { lookup: async () => [{ address: '8.8.8.8' }] })).verdict, 'deny')
})

test('ruleMatches supports tool arrays, equals, contains, regex and oneOf', () => {
  const rule = { tool: ['pwsh', 'bash'], match: { contains: { command: 'git push' }, regex: { command: '^git\\s+push' }, oneOf: { 'env.FORCE': [true, 'yes'] } } }
  assert.equal(ruleMatches(rule, 'pwsh', { command: 'git push origin main', env: { FORCE: true } }), true)
  assert.equal(ruleMatches(rule, 'read', { command: 'git push origin main', env: { FORCE: true } }), false)
  assert.equal(ruleMatches(rule, 'bash', { command: 'echo git push', env: { FORCE: true } }), false)
  assert.equal(ruleMatches(rule, 'pwsh', { command: 'git push', env: { FORCE: false } }), false)
  assert.equal(ruleMatches({ tool: '*', match: { equals: { path: 'a/b.txt' } } }, 'write', { path: 'a/b.txt' }), true)
  assert.equal(ruleMatches({ tool: 'x' }, 'x', {}), true)
})

test('GrantStore persists, consumes and revokes scoped grants', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cairnline-grants-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'grants.jsonl')
  let clock = 1000
  const log = new JsonlLog(file, { now: () => clock })
  const grants = new GrantStore({ log, ttlMs: 100, usesLeft: 2, now: () => clock })
  const digest = argsDigest({ command: 'git status' })
  const grant = grants.add({ tool: 'pwsh', argsDigest: digest, sessionId: 's1', reason: 'approved once' })
  assert.equal(grant.usesLeft, 2)
  assert.equal(grants.findMatch({ tool: 'pwsh', digest, sessionId: 's1' }).id, grant.id)
  assert.equal(grants.findMatch({ tool: 'pwsh', digest, sessionId: 's2' }), null)
  assert.equal(grants.findMatch({ tool: 'pwsh', digest: argsDigest({ command: 'rm' }), sessionId: 's1' }), null)
  grants.consume(grant.id)
  grants.consume(grant.id)
  assert.equal(grants.findMatch({ tool: 'pwsh', digest, sessionId: 's1' }), null)
  // Persistence: reopen from log and see the exhausted grant.
  const reopened = new GrantStore({ log: new JsonlLog(file), now: () => clock })
  assert.equal(reopened.list().length, 1)
  assert.equal(reopened.findMatch({ tool: 'pwsh', digest, sessionId: 's1' }), null)
  // A fresh grant expires with time.
  const short = reopened.add({ tool: 'web_fetch', ttlMs: 10, usesLeft: null })
  assert.ok(reopened.findMatch({ tool: 'web_fetch', digest: 'x', sessionId: 's' }))
  clock += 11
  assert.equal(reopened.findMatch({ tool: 'web_fetch', digest: 'x', sessionId: 's' }), null)
  reopened.revoke(short.id, { reason: 'done' })
  assert.equal(reopened.list().find((g) => g.id === short.id).revokedAt, 1011)
})

test('PolicyEngine: ask is remembered by exact args, deny cannot be granted, SSRF blocks first', async () => {
  const digest = argsDigest({ command: 'git push origin main' })
  const grants = new GrantStore({ ttlMs: 60_000, usesLeft: 1 })
  const engine = new PolicyEngine({
    grants, ssrf: { enabled: true },
    rules: [
      { id: 'ask-push', tool: 'pwsh', decision: 'ask', match: { contains: { command: 'git push' } } },
      { id: 'deny-format', tool: 'pwsh', decision: 'deny', reason: 'no formatting', match: { contains: { command: 'format' } } },
      { id: 'allow-read', tool: 'read', decision: 'allow' },
    ],
  })
  const call = { tool: 'pwsh', args: { command: 'git push origin main' }, sessionId: 's1' }
  let d = await engine.evaluate(call)
  assert.equal(d.decision, 'ask')
  assert.equal(d.ruleId, 'ask-push')
  assert.equal(d.argsDigest, digest)
  grants.add({ tool: 'pwsh', argsDigest: digest, sessionId: 's1', ttlMs: 60_000, usesLeft: 1 })
  d = await engine.evaluate(call)
  assert.equal(d.decision, 'allow')
  assert.ok(d.grantId)
  d = await engine.evaluate(call)
  assert.equal(d.decision, 'ask') // grant consumed
  const denied = await engine.evaluate({ tool: 'pwsh', args: { command: 'cargo format' }, sessionId: 's1' })
  assert.equal(denied.decision, 'deny')
  const ssrf = await engine.evaluate({ tool: 'web_fetch', args: { url: 'http://169.254.169.254/latest/meta-data/' }, sessionId: 's1' })
  assert.equal(ssrf.decision, 'deny')
  assert.equal(ssrf.ruleId, 'builtin:ssrf')
  const ok = await engine.evaluate({ tool: 'web_fetch', args: { url: 'https://example.com/' }, sessionId: 's1' })
  assert.equal(ok.decision, 'allow')
  const allowedRead = await engine.evaluate({ tool: 'read', args: { path: 'x' }, sessionId: 's1' })
  assert.equal(allowedRead.decision, 'allow')
  assert.equal(allowedRead.ruleId, 'allow-read')
})
