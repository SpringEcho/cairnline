#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// ADR-0095: real-provider same-budget orchestration A/B pilot.
// Arms (each on a p<1 verifiable task, with an external hidden test suite):
//   - single-pass:     one worker call, no feedback, verify externally
//   - verifier-retry:  up to MAX_CALLS attempts via MissionDriver; evaluator
//                      failure evidence is fed to the next attempt
//   - best-of-N:       up to MAX_CALLS isolated candidate worktrees via
//                      BestOfNExecutor, verified independently, winner kept
// The verifier is deterministic hidden tests (not a model judge); workers are
// real DSH headless CLI runs backed by DeepSeek. Cost is PriceTable-estimated.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { PriceTable } from '../src/budget/pricing.js'
import { officialPriceRoutes, officialPricingMeta } from '../src/config.js'
import { MissionRuntime } from '../src/mission/runtime.js'
import { MissionDriver, FunctionWorkerAdapter, FunctionEvaluator } from '../src/mission/driver.js'
import { BestOfNExecutor } from '../src/mission/best-of-n.js'
import { WorktreeManager } from '../src/mission/worktree.js'
import { REPO_TASKS, INTERVAL_HIDDEN, INTERVAL_INVALID } from './m4-stage5-repo-tasks.mjs'

const SELF = fileURLToPath(import.meta.url)
const REPO_ROOT = path.resolve(path.dirname(SELF), '..')
const PRICE_ROUTE = 'deepseek-official/deepseek-flash'
const MAX_CALLS = 3

const TASKS = [
  {
    id: 'parse-duration',
    goal: 'Implement parseDuration(input) in solution.mjs per the spec; run no network calls.',
    prompt: [
      'Create a file named solution.mjs in the current working directory. It must be an ES module exporting a function parseDuration(input).',
      'Rules:',
      '- If input is not a string, return null.',
      '- Trim leading/trailing whitespace. Empty string is invalid (return null).',
      "- Optional leading '-' makes the duration negative ('-0s' returns 0).",
      '- After the optional sign there must be one or more tokens of the form <non-negative integer><unit>, with optional whitespace (spaces, tabs or newlines) between tokens (no whitespace inside a token).',
      '- Integer tokens have no leading zeros unless the token is exactly 0 (so 0s is valid, 00s and 01h are invalid). Digits only (no decimals, no + signs, no exponents).',
      '- Each numeric token value must be <= 1,000,000. The total duration must be <= 604,800,000 ms (7 days) in absolute value. Any violation => return null.',
      '- Units (lowercase, exactly): d, h, m, s, ms.',
      '- Units must be unique and appear in strictly descending order: d > h > m > s > ms. Unknown unit, decimal, missing unit, duplicate unit or out-of-order unit => return null.',
      '- Return the total duration in integer milliseconds, negative if the input had a leading minus.',
      "Examples: '1h30m' -> 5400000; '2d 4h' -> 187200000; '250ms' -> 250; '-1m30s' -> -90000; '1s500ms' -> 1500; '7d' -> 604800000; '8d' -> null; '01h' -> null; '1000001ms' -> null; '1m1h' -> null; '1h1h' -> null; '1.5h' -> null; 'abc' -> null.",
      'After creating the file, reply with one word: done.',
    ].join('\n'),
  },
  {
    id: 'parse-csv',
    goal: 'Implement parseCsv(text) in solution.mjs per the RFC-4180-like contract; run no network calls.',
    prompt: [
      'Create a file named solution.mjs in the current working directory. It must be an ES module exporting a function parseCsv(text).',
      'Contract:',
      '- If text is not a string, throw an Error. If text starts with a single UTF-8 BOM (U+FEFF), strip it. Empty input returns [].',
      '- Return an array of records; each record is an array of string fields. Records are separated by LF (\\n) or CRLF (\\r\\n); the final record may be unterminated and a single trailing record separator does not create an extra record.',
      '- Fields are separated by commas. Preserve spaces and empty fields (e.g. "a,,b" => ["a","","b"]; "," => ["",""]). A blank line between records is a record with one empty field: "a\\n\\nb" => [["a"],[""],["b"]].',
      '- A field that starts with a double quote is quoted. Inside quotes, "" represents a literal double quote; commas, LF, CRLF and bare CR are literal characters. The closing quote must be followed immediately by a comma, LF, CRLF, or end of input; otherwise throw an Error.',
      '- An unquoted field may not contain a double quote; a bare CR not followed by LF outside quotes is invalid; an unterminated quoted field is invalid; all such cases throw an Error.',
      '- No trimming: spaces around fields are preserved. Examples: a quoted field containing a comma becomes one field; doubled quotes inside a quoted field become one literal double quote; a quoted field may contain LF or CRLF.',
      'After creating the file, reply with one word: done.',
    ].join('\n'),
  },
  {
    id: 'semver',
    goal: 'Implement parseSemver and compareSemver in solution.mjs per SemVer 2.0.0 rules; run no network calls.',
    prompt: [
      'Create a file named solution.mjs in the current working directory. It must be an ES module exporting two functions: parseSemver(v) and compareSemver(a, b).',
      'Follow Semantic Versioning 2.0.0 exactly for the rules below.',
      '- A version is MAJOR.MINOR.PATCH (three non-negative integers without leading zeros; 0 is allowed), optionally followed by -PRERELEASE and/or +BUILD.',
      '- PRERELEASE is dot-separated non-empty identifiers matching [0-9A-Za-z-]+. Numeric identifiers (only digits) must not have leading zeros (0 is allowed). Build identifiers have the same character set and may have leading zeros.',
      '- No extra whitespace, no leading v/+/-; empty identifiers are invalid; only one - and one + section; +BUILD must come after -PRERELEASE if both exist.',
      '- parseSemver(v): if v is not a string or invalid, throw an Error. Otherwise return { major, minor, patch, prerelease: string[], build: string[] } with identifiers preserved as strings (empty arrays when absent).',
      '- compareSemver(a, b): parse both (invalid/non-string throws); return -1, 0 or 1. Build metadata is ignored. Compare major/minor/patch numerically. A version without prerelease has higher precedence than one with prerelease. Prerelease identifiers are compared left-to-right: numeric vs numeric numerically; numeric has lower precedence than alphanumeric; alphanumeric compared lexically in ASCII order; if all compared identifiers are equal, the one with fewer identifiers has lower precedence.',
      'Examples: 1.0.0-alpha < 1.0.0-alpha.1 < 1.0.0-alpha.beta < 1.0.0-beta < 1.0.0-beta.2 < 1.0.0-beta.11 < 1.0.0-rc.1 < 1.0.0. compareSemver("1.0.0+1", "1.0.0+2") is 0. "1.2", "01.2.3", "1.2.3-01", "1.2.3-" and "v1.2.3" are invalid.',
      'After creating the file, reply with one word: done.',
    ].join('\n'),
  },
  {
    id: 'eval-expr-deep',
    goal: 'Implement evaluate(expr) in solution.mjs: arithmetic parser/evaluator per grammar, robust to deep nesting (20k parentheses / 10k unary chains); run no network calls.',
    prompt: [
      'Create a file named solution.mjs in the current working directory. It must be an ES module exporting a function evaluate(expr).',
      'If expr is not a string, throw an Error. Evaluate the arithmetic expression and return a finite JavaScript number; throw an Error for invalid input, division/modulo by zero, leftover tokens, or non-finite results.',
      'Grammar (spaces, tabs and newlines are allowed anywhere between tokens):',
      '  expr := term (("+" | "-") term)*',
      '  term := unary (("*" | "/" | "%") unary)*',
      '  unary := ("+" | "-") unary | power',
      '  power := primary ("^" unary)?        // right-associative; binds tighter than unary minus: -2^2 = -4, 2^-3 = 0.125, 2^3^2 = 512',
      '  primary := number | "(" expr ")"',
      '  number := digits ("." digits)? | "." digits     // no exponent notation, no signs inside number',
      '+ - * / are standard; % is JavaScript remainder (sign follows dividend); / and % by zero throw; + - * / are left-associative.',
      'Examples: "1+2*3" -> 7; "(1+2)*3" -> 9; "2^3^2" -> 512; "-2^2" -> -4; "2^-3" -> 0.125; "1--2" -> 3; "8%3" -> 2; "-8%3" -> -2; ".5+.5" -> 1; "1/0" throws; "2(3)" throws; "1e3" throws; "1+" throws.',
      'Robustness requirement: must handle expressions with up to 20,000 nested parentheses and up to 10,000 chained unary +/- signs within 2 seconds per expression, without crashing, throwing stack overflow, or returning wrong results.',
      'After creating the file, reply with one word: done.',
    ].join('\n'),
  },
  {
    id: 'eval-expr',
    goal: 'Implement evaluate(expr) in solution.mjs: arithmetic expression parser/evaluator per grammar; run no network calls.',
    prompt: [
      'Create a file named solution.mjs in the current working directory. It must be an ES module exporting a function evaluate(expr).',
      'If expr is not a string, throw an Error. Evaluate the arithmetic expression and return a finite JavaScript number; throw an Error for invalid input, division/modulo by zero, leftover tokens, or non-finite results.',
      'Grammar (spaces, tabs and newlines are allowed anywhere between tokens):',
      '  expr := term (("+" | "-") term)*',
      '  term := unary (("*" | "/" | "%") unary)*',
      '  unary := ("+" | "-") unary | power',
      '  power := primary ("^" unary)?        // right-associative; binds tighter than unary minus: -2^2 = -4, 2^-3 = 0.125, 2^3^2 = 512',
      '  primary := number | "(" expr ")"',
      '  number := digits ("." digits)? | "." digits     // no exponent notation, no signs inside number',
      '+ - * / are standard; % is JavaScript remainder (sign follows dividend); / and % by zero throw; + - * / are left-associative.',
      'Examples: "1+2*3" -> 7; "(1+2)*3" -> 9; "2^3^2" -> 512; "-2^2" -> -4; "2^-3" -> 0.125; "1--2" -> 3; "8%3" -> 2; "-8%3" -> -2; ".5+.5" -> 1; "1/0" throws; "2(3)" throws; "1e3" throws; "1+" throws.',
      'After creating the file, reply with one word: done.',
    ].join('\n'),
  },
]

{
  const baseTasks = TASKS.filter((x) => ['parse-duration', 'eval-expr', 'semver', 'parse-csv'].includes(x.id))
  const body = baseTasks.map((x) => '### ' + x.id + '\n' + x.prompt.split('\n').slice(1, -1).join('\n')).join('\n\n')
  TASKS.push({ id: 'combo', goal: 'Implement parseDuration, evaluate, parseSemver, compareSemver and parseCsv in one solution.mjs per all contracts; run no network calls.', prompt: 'Create ONE file named solution.mjs in the current working directory (an ES module) exporting ALL of: parseDuration(input), evaluate(expr), parseSemver(v), compareSemver(a, b), parseCsv(text). Each function must obey its full contract below. evaluate must additionally handle 20,000 nested parentheses and 10,000 unary +/- chains within 2 seconds without stack overflow.\n\n' + body + '\n\nAfter creating the file, reply with one word: done.' })
TASKS.push(...REPO_TASKS)
}
export const DURATION_CASES = [
  { input: '0s', expected: 0 }, { input: '1ms', expected: 1 }, { input: '1s', expected: 1000 }, { input: '250ms', expected: 250 },
  { input: '1m', expected: 60000 }, { input: '1h', expected: 3600000 }, { input: '1d', expected: 86400000 },
  { input: '1h30m', expected: 5400000 }, { input: '2d 4h', expected: 187200000 }, { input: ' 2h ', expected: 7200000 },
  { input: '-1m30s', expected: -90000 }, { input: '-0s', expected: 0 }, { input: '-5s', expected: -5000 },
  { input: '1s500ms', expected: 1500 }, { input: '1d2h3m4s5ms', expected: 86400000 + 7200000 + 180000 + 4000 + 5 },
  { input: '1d0s', expected: 86400000 }, { input: '1h 30m ', expected: 5400000 }, { input: '0d', expected: 0 }, { input: '7d', expected: 604800000 },
  { input: '1m0ms', expected: 60000 }, { input: '1h\t30m', expected: 5400000 }, { input: '1h\n30m', expected: 5400000 }, { input: '1d 2h 3m 4s 5ms', expected: 93784005 },
  { input: '-1d 2h', expected: -93600000 }, { input: '1000000ms', expected: 1000000 },
  { input: '' , expected: null }, { input: '   ', expected: null }, { input: 'abc', expected: null }, { input: '1h1h', expected: null },
  { input: '1m1h', expected: null }, { input: '1.5h', expected: null }, { input: '1 h', expected: null }, { input: '1h 30', expected: null },
  { input: '1h 30 m', expected: null }, { input: '1H', expected: null }, { input: '-', expected: null }, { input: '--1s', expected: null },
  { input: '1h-30m', expected: null }, { input: '1h30m2h', expected: null }, { input: '1s 2s', expected: null }, { input: '5', expected: null },
  { input: 5, expected: null }, { input: null, expected: null }, { input: '01h', expected: null }, { input: '00s', expected: null },
  { input: '8d', expected: null }, { input: '1000001ms', expected: null }, { input: '-8d', expected: null }, { input: '+1s', expected: null },
  { input: '1e3ms', expected: null }, { input: '.5s', expected: null },
]

export const EXPR_CASES = [
  { input: '1+2*3', expected: 7 }, { input: '(1+2)*3', expected: 9 }, { input: '2^3^2', expected: 512 }, { input: '-2^2', expected: -4 },
  { input: '2^-3', expected: 0.125 }, { input: '1--2', expected: 3 }, { input: '1+-2', expected: -1 }, { input: '2*-3', expected: -6 },
  { input: '8%3', expected: 2 }, { input: '-8%3', expected: -2 }, { input: '8%-3', expected: 2 }, { input: '-8%-3', expected: -2 },
  { input: '0.1+0.2', expected: 0.1 + 0.2 }, { input: '.5+.5', expected: 1 }, { input: '10/4', expected: 2.5 }, { input: '((2))', expected: 2 },
  { input: '  \t2 ^ 3 ^ 2\n', expected: 512 }, { input: '2^3*4', expected: 32 }, { input: '4/2/2', expected: 1 }, { input: '10-3-2', expected: 5 },
  { input: '1 - - 2', expected: 3 }, { input: '--2', expected: 2 }, { input: '+2', expected: 2 }, { input: '2^+3', expected: 8 },
  { input: '01+1', expected: 2 }, { input: '2^-2^2', expected: 0.0625 }, { input: '3.5*2', expected: 7 }, { input: '6 % 2.5', expected: 1 },
  { input: '1/0', throws: true }, { input: '1%0', throws: true }, { input: '0/0', throws: true }, { input: '2^10000', throws: true },
  { input: '', throws: true }, { input: '   ', throws: true }, { input: 'abc', throws: true }, { input: '1+', throws: true }, { input: '2(3)', throws: true },
  { input: '()', throws: true }, { input: '(1+2', throws: true }, { input: '1 2', throws: true }, { input: '2**3', throws: true },
  { input: '1.2.3', throws: true }, { input: '.', throws: true }, { input: '1e3', throws: true }, { input: '2^', throws: true }, { input: '1..2', throws: true },
  { input: 5, throws: true }, { input: null, throws: true },
]
export async function verifyExpression(dir) {
  const file = path.join(dir, 'solution.mjs')
  if (!fs.existsSync(file)) return { pass: false, failures: ['solution.mjs was not created'] }
  let fn
  try { const mod = await import(pathToFileURL(file).href + '?t=' + Date.now() + Math.random()); fn = mod.evaluate } catch (error) { return { pass: false, failures: ['load failed: ' + String(error?.message ?? error).slice(0, 200)] } }
  if (typeof fn !== 'function') return { pass: false, failures: ['evaluate is not exported as a function'] }
  const failures = []
  for (const c of EXPR_CASES) {
    let actual; let threw = false
    try { actual = await fn(c.input) } catch { threw = true }
    let ok
    if (c.throws) ok = threw
    else if (threw) ok = false
    else if (typeof actual !== 'number' || !Number.isFinite(actual)) ok = false
    else ok = Math.abs(actual - c.expected) <= 1e-9 * Math.max(1, Math.abs(c.expected))
    if (!ok) { failures.push(JSON.stringify(c.input) + ' expected ' + (c.throws ? 'throw' : JSON.stringify(c.expected)) + ', got ' + (threw ? 'THREW' : JSON.stringify(actual))); if (failures.length >= 8) break }
  }
  return { pass: failures.length === 0, failures }
}

export const SEMVER_VALID = [
  { input: '0.0.0', expected: { major: 0, minor: 0, patch: 0, prerelease: [], build: [] } },
  { input: '1.2.3', expected: { major: 1, minor: 2, patch: 3, prerelease: [], build: [] } },
  { input: '10.20.30', expected: { major: 10, minor: 20, patch: 30, prerelease: [], build: [] } },
  { input: '1.0.0-alpha', expected: { major: 1, minor: 0, patch: 0, prerelease: ['alpha'], build: [] } },
  { input: '1.0.0-alpha.1', expected: { major: 1, minor: 0, patch: 0, prerelease: ['alpha', '1'], build: [] } },
  { input: '1.0.0-0.3.7', expected: { major: 1, minor: 0, patch: 0, prerelease: ['0', '3', '7'], build: [] } },
  { input: '1.0.0-x.7.z.92', expected: { major: 1, minor: 0, patch: 0, prerelease: ['x', '7', 'z', '92'], build: [] } },
  { input: '1.0.0+20130313144700', expected: { major: 1, minor: 0, patch: 0, prerelease: [], build: ['20130313144700'] } },
  { input: '1.0.0-beta+exp.sha.5114f85', expected: { major: 1, minor: 0, patch: 0, prerelease: ['beta'], build: ['exp', 'sha', '5114f85'] } },
  { input: '1.0.0-alpha+001', expected: { major: 1, minor: 0, patch: 0, prerelease: ['alpha'], build: ['001'] } },
  { input: '1.0.0--', expected: { major: 1, minor: 0, patch: 0, prerelease: ['-'], build: [] } },
  { input: '2.0.0-rc.1+build.1', expected: { major: 2, minor: 0, patch: 0, prerelease: ['rc', '1'], build: ['build', '1'] } },
]
export const SEMVER_INVALID = ['1.2', '1', '01.2.3', '1.02.3', '1.2.03', '1.2.3-', '1.2.3+', '1.2.3-alpha..1', '1.2.3-01', '1.2.3-00', '1.2.3+meta_', 'v1.2.3', ' 1.2.3', '1.2.3 ', '1.2.3-alpha+', '1.2.3-@', '1.2.3+beta..1', '1.2.3-alpha+build+2', '1.2.3-a_b', '1.2.3.4', '-1.2.3', '1.2.3-alpha!']
export const SEMVER_ORDER = [
  ['1.0.0-alpha', '1.0.0-alpha.1', -1], ['1.0.0-alpha.1', '1.0.0-alpha.beta', -1], ['1.0.0-alpha.beta', '1.0.0-beta', -1],
  ['1.0.0-beta', '1.0.0-beta.2', -1], ['1.0.0-beta.2', '1.0.0-beta.11', -1], ['1.0.0-beta.11', '1.0.0-rc.1', -1], ['1.0.0-rc.1', '1.0.0', -1],
  ['1.0.0', '1.0.0-alpha', 1], ['1.0.0-alpha', '1.0.0-alpha', 0], ['1.0.0+1', '1.0.0+2', 0], ['1.0.0-alpha+1', '1.0.0-alpha.1', -1],
  ['2.0.0', '1.9.9', 1], ['1.10.0', '1.2.0', 1], ['1.0.0-alpha', '1.0.0-alpha.beta', -1], ['1.0.0-1', '1.0.0-alpha', -1], ['1.0.0-alpha', '1.0.0-1', 1],
  ['1.0.0-2', '1.0.0-11', -1], ['1.0.0-a.1', '1.0.0-a.2', -1], ['1.0.0-alpha', '1.0.0-alpha.1', -1],
]
export async function verifySemver(dir) {
  const file = path.join(dir, 'solution.mjs')
  if (!fs.existsSync(file)) return { pass: false, failures: ['solution.mjs was not created'] }
  let mod
  try { mod = await import(pathToFileURL(file).href + '?t=' + Date.now() + Math.random()) } catch (error) { return { pass: false, failures: ['load failed: ' + String(error?.message ?? error).slice(0, 200)] } }
  const { parseSemver, compareSemver } = mod
  if (typeof parseSemver !== 'function' || typeof compareSemver !== 'function') return { pass: false, failures: ['parseSemver/compareSemver not exported as functions'] }
  const failures = []
  for (const c of SEMVER_VALID) {
    try { const v = parseSemver(c.input); const ok = v && v.major === c.expected.major && v.minor === c.expected.minor && v.patch === c.expected.patch && JSON.stringify(v.prerelease) === JSON.stringify(c.expected.prerelease) && JSON.stringify(v.build) === JSON.stringify(c.expected.build); if (!ok) failures.push('parse ' + JSON.stringify(c.input) + ' expected ' + JSON.stringify(c.expected) + ', got ' + JSON.stringify(v)) } catch (e) { failures.push('parse ' + JSON.stringify(c.input) + ' unexpectedly threw: ' + String(e?.message ?? e).slice(0, 80)) }
    if (failures.length >= 8) break
  }
  for (const s of SEMVER_INVALID) { let threw = false; try { parseSemver(s) } catch { threw = true } if (!threw) { failures.push('parse ' + JSON.stringify(s) + ' should throw but returned ' + JSON.stringify(parseSemver(s))); if (failures.length >= 8) break } }
  for (const [a, b, expected] of SEMVER_ORDER) { let actual; let threw = false; try { actual = compareSemver(a, b) } catch { threw = true } if (threw || actual !== expected) { failures.push('compare(' + JSON.stringify(a) + ', ' + JSON.stringify(b) + ') expected ' + expected + ', got ' + (threw ? 'THREW' : JSON.stringify(actual))); if (failures.length >= 8) break } }
  let threwOnNonString = false; try { parseSemver(123) } catch { threwOnNonString = true } if (!threwOnNonString) failures.push('parseSemver(non-string) must throw')
  return { pass: failures.length === 0, failures }
}

export const CSV_CASES = [
  { input: '', expected: [] }, { input: 'a,b', expected: [['a', 'b']] }, { input: 'a,b\n', expected: [['a', 'b']] }, { input: 'a,b\r\n', expected: [['a', 'b']] },
  { input: 'a,b\nc,d', expected: [['a', 'b'], ['c', 'd']] }, { input: 'a,b\r\nc,d\r\n', expected: [['a', 'b'], ['c', 'd']] },
  { input: 'a,,b', expected: [['a', '', 'b']] }, { input: ',', expected: [['', '']] }, { input: '""', expected: [['']] }, { input: '"a,b",c', expected: [['a,b', 'c']] },
  { input: '"a""b",c', expected: [['a"b', 'c']] }, { input: '"line1\nline2",x', expected: [['line1\nline2', 'x']] },
  { input: '"line1\r\nline2",x', expected: [['line1\r\nline2', 'x']] }, { input: 'a\n\nb', expected: [['a'], [''], ['b']] },
  { input: '\uFEFFa,b', expected: [['a', 'b']] }, { input: ' a , b ', expected: [[' a ', ' b ']] }, { input: '"",x', expected: [['', 'x']] },
  { input: 'a,"b\r\nc",d\ne', expected: [['a', 'b\r\nc', 'd'], ['e']] }, { input: '"a""""b"', expected: [['a""b']] },
  { input: 'a,"",b\n', expected: [['a', '', 'b']] }, { input: 'a,"b\n",c', expected: [['a', 'b\n', 'c']] }, { input: '"",""', expected: [['', '']] },
  { input: 'a, "b"', throws: true }, { input: 'a"b', throws: true }, { input: '"a"b', throws: true }, { input: '"a""', throws: true },
  { input: '"a', throws: true }, { input: 'a,"b', throws: true }, { input: 'a\rb', throws: true }, { input: 'a,b\r', throws: true },
  { input: '"a" ,b', throws: true }, { input: 'a,"b"c', throws: true }, { input: 'a,"b",c\n"d', throws: true }, { input: 'a,"b""c",d', expected: [['a', 'b"c', 'd']] },
  { input: 'x,"y\rz",w', expected: [['x', 'y\rz', 'w']] }, { input: 'a,b\r\n\r\nc', expected: [['a', 'b'], [''], ['c']] },
]
export async function verifyCsv(dir) {
  const file = path.join(dir, 'solution.mjs')
  if (!fs.existsSync(file)) return { pass: false, failures: ['solution.mjs was not created'] }
  let fn
  try { const mod = await import(pathToFileURL(file).href + '?t=' + Date.now() + Math.random()); fn = mod.parseCsv } catch (error) { return { pass: false, failures: ['load failed: ' + String(error?.message ?? error).slice(0, 200)] } }
  if (typeof fn !== 'function') return { pass: false, failures: ['parseCsv is not exported as a function'] }
  const failures = []
  for (const c of CSV_CASES) {
    let actual; let threw = false
    try { actual = fn(c.input) } catch { threw = true }
    const ok = c.throws ? threw : (!threw && JSON.stringify(actual) === JSON.stringify(c.expected))
    if (!ok) { failures.push(JSON.stringify(c.input) + ' expected ' + (c.throws ? 'throw' : JSON.stringify(c.expected)) + ', got ' + (threw ? 'THREW' : JSON.stringify(actual))); if (failures.length >= 8) break }
  }
  return { pass: failures.length === 0, failures }
}

export async function verifyExpressionDeep(dir) {
  const base = await verifyExpression(dir)
  if (!base.pass) return base
  const file = path.join(dir, 'solution.mjs')
  let fn
  try { const mod = await import(pathToFileURL(file).href + '?t=' + Date.now() + Math.random()); fn = mod.evaluate } catch (error) { return { pass: false, failures: ['load failed: ' + String(error?.message ?? error).slice(0, 200)] } }
  const deepCases = [
    { input: '('.repeat(20000) + '1' + ')'.repeat(20000), expected: 1 },
    { input: '-'.repeat(5001) + '1', expected: -1 },
    { input: '+'.repeat(5000) + '2*3', expected: 6 },
    { input: '1+'.repeat(5000) + '1', expected: 5001 },
    { input: '('.repeat(2500) + '2^3^2' + ')'.repeat(2500), expected: 512 },
  ]
  const failures = []
  for (const c of deepCases) {
    const started = Date.now(); let actual; let threw = null
    try { actual = fn(c.input) } catch (error) { threw = String(error?.message ?? error).slice(0, 120) }
    const ms = Date.now() - started
    const ok = threw === null && typeof actual === 'number' && actual === c.expected && ms <= 3000
    if (!ok) { failures.push('deep case ' + JSON.stringify(c.input.slice(0, 24)) + '... expected ' + c.expected + ' in <=3000ms, got ' + (threw ? 'THREW ' + threw : JSON.stringify(actual)) + ' in ' + ms + 'ms'); if (failures.length >= 4) break }
  }
  return { pass: failures.length === 0, failures }
}

export async function verifyCombo(dir) {
  const parts = []
  for (const id of ['parse-duration', 'eval-expr-deep', 'semver', 'parse-csv']) { const r = await verifySolution(dir, id); parts.push([id, r]) }
  const failures = []
  for (const [id, r] of parts) for (const f of r.failures || []) failures.push(id + ': ' + f)
  return { pass: failures.length === 0, failures: failures.slice(0, 10) }
}

export async function verifySolution(dir, taskId = 'parse-duration') {
  if (taskId === 'eval-expr') return verifyExpression(dir)
  if (taskId === 'semver') return verifySemver(dir)
  if (taskId === 'parse-csv') return verifyCsv(dir)
  if (taskId === 'eval-expr-deep') return verifyExpressionDeep(dir)
  if (taskId === 'combo') return verifyCombo(dir)
  const file = path.join(dir, 'solution.mjs')
  if (!fs.existsSync(file)) return { pass: false, failures: ['solution.mjs was not created'] }
  let fn
  try { const mod = await import(pathToFileURL(file).href + '?t=' + Date.now() + Math.random()); fn = mod.parseDuration } catch (error) { return { pass: false, failures: [`load failed: ${String(error?.message ?? error).slice(0, 200)}`] } }
  if (typeof fn !== 'function') return { pass: false, failures: ['parseDuration is not exported as a function'] }
  const failures = []
  for (const c of DURATION_CASES) {
    let actual; let threw = null
    try { actual = await fn(c.input) } catch (error) { threw = String(error?.message ?? error).slice(0, 120) }
    const ok = threw === null && (actual === c.expected || (typeof actual === 'number' && typeof c.expected === 'number' && Number.isNaN(actual) && Number.isNaN(c.expected)))
    if (!ok) { failures.push(`${JSON.stringify(c.input)} expected ${JSON.stringify(c.expected)}, got ${threw ? 'THREW ' + threw : JSON.stringify(actual)}`); if (failures.length >= 8) break }
  }
  return { pass: failures.length === 0, failures }
}

function runDsh({ nodeExe, dshBin, env, profile, cwd, prompt, timeoutMs = 300000 }) {
  return new Promise((resolve) => {
    const started = Date.now(); let stdout = '', stderr = '', settled = false
    let child
    try { child = spawn(nodeExe, [dshBin, '--profile', profile, '--json', prompt], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }) } catch (error) { resolve({ status: null, stdout: '', stderr: String(error?.message ?? error), usage: emptyUsage(), durationMs: 0, finalText: '' }); return }
    const timer = setTimeout(() => { if (settled) return; try { child.kill() } catch {} }, timeoutMs)
    child.stdout.on('data', (c) => { stdout += c.toString() }); child.stderr.on('data', (c) => { stderr += c.toString() })
    child.on('error', (e) => { if (settled) return; settled = true; clearTimeout(timer); resolve({ status: null, stdout, stderr: stderr + '\n' + e.message, usage: emptyUsage(), durationMs: Date.now() - started, finalText: '' }) })
    child.on('close', (code) => {
      if (settled) return; settled = true; clearTimeout(timer)
      const usage = emptyUsage(); let finalText = ''
      for (const line of stdout.split('\n')) { let ev; try { ev = JSON.parse(line) } catch { continue } if (ev?.type === 'status' && ev.phase === 'step_end' && ev.usage) { usage.requests++; usage.inputTokens += Number(ev.usage.inputTokens ?? 0) || 0; usage.outputTokens += Number(ev.usage.outputTokens ?? 0) || 0; usage.cacheReadTokens += Number(ev.usage.cacheReadTokens ?? 0) || 0; usage.cacheWriteTokens += Number(ev.usage.cacheWriteTokens ?? 0) || 0 } else if (ev?.type === 'final') finalText = String(ev.text ?? '') }
      resolve({ status: code, stdout, stderr, usage, durationMs: Date.now() - started, finalText })
    })
  })
}
const emptyUsage = () => ({ inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, requests: 0 })
const addUsage = (a, b) => ({ inputTokens: a.inputTokens + b.inputTokens, outputTokens: a.outputTokens + b.outputTokens, cacheReadTokens: a.cacheReadTokens + b.cacheReadTokens, cacheWriteTokens: a.cacheWriteTokens + b.cacheWriteTokens, requests: a.requests + b.requests })
const zeroUsage = () => emptyUsage()

function git(cwd, args) { const r = spawnSync('git', ['-c', 'user.name=Cairnline', '-c', 'user.email=cairnline@local', ...args], { cwd, encoding: 'utf8', windowsHide: true }); if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${(r.stderr || r.stdout || '').slice(0, 300)}`); return r.stdout.trim() }
function makeRepo(root, setup) { const repo = path.join(root, 'repo'); fs.mkdirSync(repo, { recursive: true }); git(repo, ['init']); if (typeof setup === 'function') setup(repo); if (setup) { git(repo, ['add', '-A']); git(repo, ['commit', '-m', 'task base']) } else git(repo, ['commit', '--allow-empty', '-m', 'task base']); return repo }

async function verifyTask(dir, task) { return typeof task.verify === 'function' ? task.verify(dir) : verifySolution(dir, task.id) }

export async function runArm({ arm, task, repeat, ctx, baseDir, maxCalls = MAX_CALLS }) {
  const runUsage = { usage: zeroUsage(), calls: 0, durationMs: 0 }
  const callWorker = async (cwd, prompt) => { runUsage.calls++; const r = await runDsh({ ...ctx, cwd, prompt }); runUsage.usage = addUsage(runUsage.usage, r.usage); runUsage.durationMs += r.durationMs; return r }
  const started = Date.now()
  if (arm === 'single-pass') {
    const dir = path.join(baseDir, `single-${task.id}-r${repeat}`); fs.mkdirSync(dir, { recursive: true })
    if (typeof task.setup === 'function') task.setup(dir)
    await callWorker(dir, task.prompt)
    const v = await verifyTask(dir, task)
    return { arm, taskId: task.id, repeat, pass: v.pass, modelCalls: runUsage.calls, usage: runUsage.usage, durationMs: Date.now() - started, failures: v.failures.slice(0, 3) }
  }
  if (arm === 'verifier-retry') {
    const dir = path.join(baseDir, `retry-${task.id}-r${repeat}`); fs.mkdirSync(dir, { recursive: true })
    if (typeof task.setup === 'function') task.setup(dir)
    const rt = new MissionRuntime({ file: path.join(baseDir, `retry-${task.id}-r${repeat}-mission`, 'events.jsonl') })
    const mid = `m4s5-retry-${task.id}-${repeat}`
    rt.createMission({ id: mid, goal: task.goal }); rt.acceptPlan(mid, { tasks: [{ id: 'solve', goal: task.goal, deps: [], maxAttempts: maxCalls }], expectedRevision: rt.getMission(mid).revision }); rt.armMission(mid, { expectedRevision: rt.getMission(mid).revision }); rt.startMission(mid, { expectedRevision: rt.getMission(mid).revision })
    let lastFailures = []
    const worker = new FunctionWorkerAdapter({ id: 'dsh-headless-worker', run: async (input) => {
      let prompt = task.prompt
      if (input.verificationFeedback) prompt += `\n\nYour previous submission failed the hidden tests. Fix it using this feedback:\n${input.verificationFeedback.reason}\n${(input.verificationFeedback.evidence || []).map((e) => typeof e === 'string' ? e : e.note || JSON.stringify(e)).join('\n')}`
      await callWorker(dir, prompt); return { output: { text: 'submitted' } }
    } })
    const evaluator = new FunctionEvaluator({ id: 'hidden-tests', evaluate: async () => {
      const v = await verifyTask(dir, task); lastFailures = v.failures
      if (v.pass) return { verdict: 'pass', evidence: [{ hash: `hidden-tests-pass-${runUsage.calls}`, note: `${task.id} hidden tests passed` }], reason: 'all hidden tests passed' }
      return { verdict: 'fail', reason: `Hidden tests failed (${v.failures.length} shown)`, evidence: [{ note: v.failures.slice(0, 5).join(' | '), category: 'hidden-test-failure' }] }
    } })
    const result = await new MissionDriver({ runtime: rt }).runUntilIdle(mid, { worker, evaluator, maxSteps: maxCalls * 2 })
    return { arm, taskId: task.id, repeat, pass: result.status === 'completed', modelCalls: runUsage.calls, usage: runUsage.usage, durationMs: Date.now() - started, retries: result.retries, feedbackDeliveries: result.feedbackDeliveries, failures: lastFailures.slice(0, 3) }
  }
  if (arm === 'best-of-n') {
    const repo = makeRepo(path.join(baseDir, `bon-${task.id}-r${repeat}`), task.setup); const worktrees = new WorktreeManager({ repoDir: repo, worktreeDir: path.join(baseDir, `bon-${task.id}-r${repeat}-wt`) })
    let candidateFailures = []
    const worker = { id: 'dsh-headless-worker', run: async (input) => { const r = await callWorker(input.cwd, task.prompt); return { output: { text: r.finalText || 'done' }, costMicros: priceUsage(r.usage).costMicros } } }
    const evaluator = { id: 'hidden-tests', evaluate: async (input) => { const v = await verifyTask(input.worktreePath, task); if (v.pass) return { verdict: 'pass', evidence: [{ hash: `hidden-tests-pass-${input.candidate.index + 1}`, note: `${DURATION_CASES.length} hidden cases passed` }], reason: 'all hidden tests passed', score: 1 }; candidateFailures = v.failures; return { verdict: 'fail', reason: `Hidden tests failed (${v.failures.length} shown)`, evidence: [{ note: v.failures.slice(0, 5).join(' | '), category: 'hidden-test-failure' }] } } }
    const outcome = await new BestOfNExecutor().run({ task: { id: `${task.id}-${repeat}`, goal: task.goal }, worker, evaluator, candidates: maxCalls, concurrency: Math.min(2, maxCalls), worktrees, stopOnPass: true })
    return { arm, taskId: task.id, repeat, pass: outcome.passing, modelCalls: runUsage.calls, candidatesStarted: outcome.candidatesStarted, selected: outcome.selected ? { index: outcome.selected.index, verdict: outcome.selected.verdict, reason: outcome.selected.reason, branch: outcome.selected.branch } : null, usage: runUsage.usage, durationMs: Date.now() - started, failures: candidateFailures.slice(0, 3) }
  }
  if (arm === 'mission-best-of-n') {
    const repo = makeRepo(path.join(baseDir, `mission-bon-${task.id}-r${repeat}`), task.setup)
    const worktrees = new WorktreeManager({ repoDir: repo, worktreeDir: path.join(baseDir, `mission-bon-${task.id}-r${repeat}-wt`) })
    const rt = new MissionRuntime({ file: path.join(baseDir, `mission-bon-${task.id}-r${repeat}`, 'events.jsonl') })
    const mid = `m4s5-mbon-${task.id}-${repeat}`
    rt.createMission({ id: mid, goal: task.goal }); rt.acceptPlan(mid, { tasks: [{ id: 'solve', goal: task.goal, deps: [], maxAttempts: maxCalls }], expectedRevision: rt.getMission(mid).revision }); rt.armMission(mid, { expectedRevision: rt.getMission(mid).revision }); rt.startMission(mid, { expectedRevision: rt.getMission(mid).revision })
    const worker = { id: 'dsh-headless-worker', run: async (input) => { const r = await callWorker(input.cwd, task.prompt); return { output: { text: r.finalText || 'done' }, checkpoint: { sessionSeq: 1, candidate: input.candidate.index }, costMicros: priceUsage(r.usage).costMicros } } }
    const evaluator = { id: 'hidden-tests', evaluate: async (input) => { const dir = input.worktreePath || input.attempt?.output?.worktreePath || input.attempt?.worktreePath; const v = await verifyTask(dir, task); if (v.pass) return { verdict: 'pass', reason: 'all hidden tests passed', evidence: [{ hash: `hidden-pass-${(input.candidate?.index ?? 0) + 1}`, note: 'hidden tests passed' }], score: 1 }; return { verdict: 'fail', reason: 'Hidden tests failed (hidden acceptance)', evidence: [{ note: v.failures.slice(0, 5).join(' | '), category: 'hidden-test-failure' }] } } }
    const result = await new MissionDriver({ runtime: rt }).runBestOfN(mid, { worker, evaluator, candidates: maxCalls, concurrency: Math.min(2, maxCalls), worktrees, baseRef: 'HEAD' })
    const mission = rt.getMission(mid); const attempts = rt.listAttempts(mid); const evaluations = rt.listEvaluations(mid)
    return { arm, taskId: task.id, repeat, pass: result.verdict === 'pass' && mission.status === 'completed', modelCalls: runUsage.calls, candidateRuns: result.candidateRuns ?? result.trials?.length ?? 0, selected: result.selected ?? null, status: result.status, missionStatus: mission.status, attempts: attempts.length, evaluations: evaluations.length, evaluationVerdict: evaluations[evaluations.length - 1]?.verdict ?? null, checkpoint: attempts[attempts.length - 1]?.checkpoint ?? null, usage: runUsage.usage, durationMs: Date.now() - started, failures: result.verdict === 'pass' ? [] : (result.trials?.[0]?.evidence ?? []).map((e) => e.note || JSON.stringify(e)).slice(0, 3) }
  }
  throw new Error(`unknown arm: ${arm}`)
}

let pricer = null
function priceUsage(usage) { if (!pricer) pricer = new PriceTable(officialPriceRoutes(), officialPricingMeta()); try { return { costMicros: pricer.priceUsage(PRICE_ROUTE, usage).costMicros } } catch { return { costMicros: 0 } } }

export async function selfTest() {
  const checks = []; const check = (name, fn) => { try { fn(); checks.push({ name, pass: true }) } catch (e) { checks.push({ name, pass: false, error: String(e?.message ?? e) }) } }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cairnline-m4s5-self-'))
  try {
    await verifySolution(path.join(tmp, 'missing')).then((v) => check('missing solution fails', () => { if (v.pass || !/not created/.test(v.failures[0])) throw new Error(JSON.stringify(v)) }))
    const goodDir = path.join(tmp, 'good'); fs.mkdirSync(goodDir, { recursive: true })
    fs.writeFileSync(path.join(goodDir, 'solution.mjs'), `const MULT = { d: 86400000, h: 3600000, m: 60000, s: 1000, ms: 1 }; const ORDER = { d: 5, h: 4, m: 3, s: 2, ms: 1 }; export function parseDuration(input) { if (typeof input !== 'string') return null; let s = input.trim(); if (!s) return null; let sign = 1; if (s.startsWith('-')) { sign = -1; s = s.slice(1) } if (!s) return null; let total = 0; let prev = Infinity; let first = true; while (s.length) { if (!first) { s = s.replace(/^\\s+/, ''); if (!s) return null } const m = /^(0|[1-9]\\d*)(ms|d|h|m|s)/.exec(s); if (!m) return null; const n = Number(m[1]), unit = m[2]; if (n > 1000000) return null; if (ORDER[unit] >= prev) return null; prev = ORDER[unit]; total += n * MULT[unit]; if (total > 604800000) return null; s = s.slice(m[0].length); first = false } return sign * total }\n`)
    await verifySolution(goodDir).then((v) => check('reference solution passes all hidden cases', () => { if (!v.pass) throw new Error(v.failures.join('; ')) }))
    const badDir = path.join(tmp, 'bad'); fs.mkdirSync(badDir, { recursive: true }); fs.writeFileSync(path.join(badDir, 'solution.mjs'), "export function parseDuration(input) { return input === '1h30m' ? 5400000 : null }\n")
    await verifySolution(badDir).then((v) => check('partial solution is rejected with concrete failures', () => { if (v.pass || v.failures.length === 0) throw new Error('should fail') }))
    const exprGood = path.join(tmp, 'expr-good'); fs.mkdirSync(exprGood, { recursive: true })
    fs.writeFileSync(path.join(exprGood, 'solution.mjs'), `export function evaluate(input) { if (typeof input !== 'string') throw new Error('type'); const s = input; let i = 0; const ws = () => { while (i < s.length && /\\s/.test(s[i])) i++ }; const peek = () => { ws(); return s[i] }; const expr = () => { let v = term(); for (;;) { const c = peek(); if (c === '+') { i++; v += term() } else if (c === '-') { i++; v -= term() } else return v } }; const term = () => { let v = unary(); for (;;) { const c = peek(); if (c === '*') { i++; v *= unary() } else if (c === '/') { i++; const d = unary(); if (d === 0) throw new Error('zero'); v /= d } else if (c === '%') { i++; const d = unary(); if (d === 0) throw new Error('zero'); v %= d } else return v } }; const unary = () => { const c = peek(); if (c === '+') { i++; return unary() } if (c === '-') { i++; return -unary() } return power() }; const power = () => { const b = primary(); if (peek() === '^') { i++; return Math.pow(b, unary()) } return b }; const primary = () => { ws(); if (s[i] === '(') { i++; const v = expr(); if (peek() !== ')') throw new Error('paren'); i++; return v } const m = /^(?:\\d+(?:\\.\\d+)?|\\.\\d+)/.exec(s.slice(i)); if (!m) throw new Error('token'); i += m[0].length; return Number(m[0]) }; const v = expr(); ws(); if (i !== s.length) throw new Error('trailing'); if (!Number.isFinite(v)) throw new Error('nonfinite'); return v }\n`)
    await verifySolution(exprGood, 'eval-expr').then((v) => check('reference expression evaluator passes all hidden expression cases', () => { if (!v.pass) throw new Error(v.failures.join('; ')) }))
    const exprBad = path.join(tmp, 'expr-bad'); fs.mkdirSync(exprBad, { recursive: true }); fs.writeFileSync(path.join(exprBad, 'solution.mjs'), "export function evaluate(input) { return 0 }\n")
    await verifySolution(exprBad, 'eval-expr').then((v) => check('wrong expression evaluator is rejected with concrete failures', () => { if (v.pass || v.failures.length === 0) throw new Error('should fail') }))
    check('duration case table covers valid/invalid/ordering/type edge cases', () => { if (DURATION_CASES.length < 30) throw new Error('too few cases'); for (const c of DURATION_CASES) if (!('expected' in c)) throw new Error('missing expected') })
  } finally { try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {} }
  return { pass: checks.every((c) => c.pass), checks }
}

async function main() {
  const args = process.argv.slice(2); const arg = (n, d) => { const i = args.indexOf(n); return i >= 0 && args[i + 1] ? args[i + 1] : d }
  if (args.includes('--self-test')) { const r = await selfTest(); for (const c of r.checks) console.log(`${c.pass ? 'PASS' : 'FAIL'} ${c.name}${c.error ? ': ' + c.error : ''}`); console.log(`self-test ${r.pass ? 'PASS' : 'FAIL'} (${r.checks.filter((c) => c.pass).length}/${r.checks.length}) — offline, no real-provider data`); process.exitCode = r.pass ? 0 : 1; return }
  const apiKey = process.env.DEEPSEEK_API_KEY
  if (!apiKey) { console.error('m4-stage5-orchestration-ab: DEEPSEEK_API_KEY missing (env only); fail-closed'); process.exitCode = 2; return }
  const repeats = Math.max(1, Number(arg('--repeats', '3')) || 3)
  const only = arg('--tasks', null); const tasksToRun = only ? TASKS.filter((x) => only.split(',').includes(x.id)) : TASKS; if (!tasksToRun.length) { console.error('no matching tasks'); process.exitCode = 2; return }
  const onlyArms = arg('--arms', null); const armsToRun = onlyArms ? onlyArms.split(',') : ['single-pass', 'verifier-retry', 'best-of-n']
  const outJson = path.resolve(REPO_ROOT, arg('--out', 'evals/reports/m4-stage5-orchestration-ab.json')); const outMd = outJson.replace(/\.json$/i, '.md')
  const installDir = process.env.DSH_INSTALL_DIR || 'C:/Users/Fancy/AppData/Roaming/npm/node_modules/@deepseek-ai/dsh'; const dshBin = path.join(installDir, 'lib', 'bin.js'); const nodeExe = process.execPath
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cairnline-m4s5-')); const tempHome = path.join(baseDir, 'dsh-home'); fs.mkdirSync(tempHome, { recursive: true })
  const env = { ...process.env, DSH_HOME: tempHome, DSH_AGENTS_HOME: path.join(tempHome, 'agents-home'), DEEPSEEK_BASE_URL: 'https://api.deepseek.com/anthropic', DEEPSEEK_API_KEY: apiKey }
  const sync = (argv) => spawnSync(nodeExe, [dshBin, ...argv], { cwd: tempHome, env, encoding: 'utf8', timeout: 120000, windowsHide: true })
  const prof = sync(['--profile', 'm4s5-worker', '--from-default-profile', 'headless', '--dump-config']); if (prof.status !== 0) throw new Error('profile create failed: ' + (prof.stderr || prof.stdout || '').slice(-400))
  const dshVersion = JSON.parse(fs.readFileSync(path.join(installDir, 'package.json'), 'utf8')).version
  const runs = []
  try {
    for (const task of tasksToRun) for (const arm of armsToRun) for (let rep = 1; rep <= repeats; rep++) {
      const r = await runArm({ arm, task, repeat: rep, ctx: { nodeExe, dshBin, env, profile: 'm4s5-worker' }, baseDir, maxCalls: MAX_CALLS })
      r.costMicros = priceUsage(r.usage).costMicros; runs.push(r)
      console.log(`[${arm}] ${task.id} r${rep}: pass=${r.pass} calls=${r.modelCalls} tokens=${r.usage.inputTokens}/${r.usage.outputTokens} costMicros=${r.costMicros} ${r.durationMs}ms${r.failures?.length ? ' fail=' + r.failures[0] : ''}`)
    }
  } finally { try { fs.rmSync(baseDir, { recursive: true, force: true }) } catch {} }
  const summarize = (arm) => { const rr = runs.filter((r) => r.arm === arm); const n = rr.length; const passed = rr.filter((r) => r.pass).length; const sum = (f) => rr.reduce((a, r) => a + (f(r) || 0), 0); return { runs: n, passed, successRate: n ? passed / n : 0, meanModelCalls: n ? sum((r) => r.modelCalls) / n : 0, totalModelCalls: sum((r) => r.modelCalls), totalTokensIn: sum((r) => r.usage.inputTokens), totalTokensOut: sum((r) => r.usage.outputTokens), totalTokens: sum((r) => r.usage.inputTokens + r.usage.outputTokens), totalCostMicros: sum((r) => r.costMicros), costPerSolvedMicros: passed ? Math.round(sum((r) => r.costMicros) / passed) : null, meanDurationMs: n ? Math.round(sum((r) => r.durationMs) / n) : null } }
  const arms = {}; for (const a of armsToRun) arms[a] = summarize(a)
  const report = { generatedAt: new Date().toISOString(), kind: 'm4-stage5-orchestration-ab', realProvider: true, provider: { name: 'DeepSeek chat', baseUrl: 'https://api.deepseek.com/anthropic', credentialSource: 'environment only (not persisted)' }, dshVersion, node: process.version, repeats, callBudget: MAX_CALLS, tasks: tasksToRun.map((t) => ({ id: t.id, goal: t.goal, hiddenCases: t.id === 'eval-expr' ? EXPR_CASES.length : t.id === 'eval-expr-deep' ? EXPR_CASES.length + 5 : t.id === 'semver' ? SEMVER_VALID.length + SEMVER_INVALID.length + SEMVER_ORDER.length : t.id === 'parse-csv' ? CSV_CASES.length : t.id === 'combo' ? DURATION_CASES.length + EXPR_CASES.length + 5 + SEMVER_VALID.length + SEMVER_INVALID.length + SEMVER_ORDER.length + CSV_CASES.length : t.id === 'repo-interval' ? INTERVAL_HIDDEN.length + INTERVAL_INVALID.length : t.id === 'repo-bestofn' ? 5 : t.id === 'repo-guard' ? 11 : DURATION_CASES.length })), arms, runs, caveat: `Pilot: ${tasksToRun.length} synthetic verifiable tasks (${tasksToRun.map((t) => t.id + ':' + (t.id === 'eval-expr' ? EXPR_CASES.length : t.id === 'eval-expr-deep' ? EXPR_CASES.length + 5 : t.id === 'semver' ? SEMVER_VALID.length + SEMVER_INVALID.length + SEMVER_ORDER.length : t.id === 'parse-csv' ? CSV_CASES.length : t.id === 'combo' ? DURATION_CASES.length + EXPR_CASES.length + 5 + SEMVER_VALID.length + SEMVER_INVALID.length + SEMVER_ORDER.length + CSV_CASES.length : t.id === 'repo-interval' ? INTERVAL_HIDDEN.length + INTERVAL_INVALID.length : t.id === 'repo-bestofn' ? 5 : t.id === 'repo-guard' ? 11 : DURATION_CASES.length)).join(', ')}), ${repeats} repeats per arm, one model/day. Arms share a ${MAX_CALLS}-model-call ceiling (single-pass uses 1 call by definition; verifier-retry up to ${MAX_CALLS} sequential attempts with hidden-test failure evidence fed back; best-of-N up to ${MAX_CALLS} isolated worktree candidates with early stop on pass). Verifier is deterministic hidden tests, not a model judge. costMicros is a PriceTable estimate, not provider billing. Small sample: no statistical-significance claim.` }
  fs.mkdirSync(path.dirname(outJson), { recursive: true }); fs.writeFileSync(outJson, JSON.stringify(report, null, 2) + '\n', 'utf8')
  const md = ['# M4 stage-5 real-provider same-budget orchestration A/B pilot', '', `- generated: ${report.generatedAt}`, `- DSH ${dshVersion}; Node ${process.version}; provider DeepSeek chat; repeats/arm: ${repeats}; call budget ceiling: ${MAX_CALLS}`, '', '| Arm | Passed / runs | Success rate | Mean model calls | Tokens in | Tokens out | Cost (micro-CNY) | Cost per solved (micro-CNY) | Mean duration ms |', '|---|---:|---:|---:|---:|---:|---:|---:|---:|', ...Object.entries(arms).map(([name, a]) => `| ${name} | ${a.passed}/${a.runs} | ${a.successRate} | ${a.meanModelCalls} | ${a.totalTokensIn} | ${a.totalTokensOut} | ${a.totalCostMicros} | ${a.costPerSolvedMicros ?? 'n/a'} | ${a.meanDurationMs} |`), '', '## Per-run detail', '', '| Arm | r | pass | calls | retries | feedback | candidates | tokens in/out | cost micro-CNY | ms | first failure |', '|---|---:|---|---:|---:|---:|---:|---|---:|---:|---|', ...runs.map((r) => `| ${r.arm} | ${r.repeat} | ${r.pass} | ${r.modelCalls} | ${r.retries ?? ''} | ${r.feedbackDeliveries ?? ''} | ${r.candidatesStarted ?? ''} | ${r.usage.inputTokens}/${r.usage.outputTokens} | ${r.costMicros} | ${r.durationMs} | ${(r.failures?.[0] ?? '').replace(/\|/g, '\\|').slice(0, 120)} |`), '', '> ' + report.caveat, ''].join('\n')
  fs.writeFileSync(outMd, md, 'utf8'); console.log(md)
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === path.resolve(SELF).toLowerCase()
if (invokedDirectly) main().catch((e) => { console.error('m4-stage5-orchestration-ab failed:', e?.message ?? e); process.exitCode = 1 })
