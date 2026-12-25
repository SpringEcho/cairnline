// SPDX-License-Identifier: MIT
// ADR-0097: repo-level verifiable task fixtures for the stage-5 real-provider
// orchestration A/B. Each task seeds a small buggy repository (README contract,
// visible test, buggy implementation) and verifies the hidden contract tests.
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

const INTERVAL_README = `# interval-set

Half-open interval utilities. An interval is a tuple \`[start, end]\` representing the set of real numbers \`x\` with \`start <= x < end\`.
All functions validate their input and must NOT mutate any input array or tuple.

Input validation (all functions):
- intervals must be an array of [start, end] pairs (arrays of length 2) of finite numbers; otherwise throw an Error.
- start > end is invalid and throws an Error. start === end is an allowed empty interval and is ignored/dropped by normalize (and by every result).

## normalize(intervals)
Validate, drop empty intervals, sort by start, and merge overlapping OR touching intervals (next.start <= current.end). Return new arrays.

## union(a, b)
Return normalize([...a, ...b]).

## intersect(a, b)
Validate both, normalize both, compute pairwise overlaps where max(start) < min(end) (strict; zero-length intersections are dropped), and return the normalized result.

## subtract(a, b)
Validate both, normalize both, remove every point covered by b from a. Remaining pieces are half-open intervals and the result is normalized. b may overlap itself, be unsorted, touch boundaries, or fully cover parts of a.

## containsPoint(intervals, point)
Validate intervals and require a finite numeric point (otherwise throw an Error). Return true iff some interval contains the point with start <= point < end (end-exclusive; empty intervals never contain anything).
`

const INTERVAL_BUGGY = `// Half-open interval utilities (buggy starter implementation).
export function normalize(intervals) {
  if (!Array.isArray(intervals)) throw new TypeError('intervals must be an array')
  const sorted = intervals.slice().sort((a, b) => a[0] - b[0])
  const out = []
  for (const [start, end] of sorted) {
    if (!out.length) out.push([start, end])
    else {
      const last = out[out.length - 1]
      if (start < last[1]) last[1] = Math.max(last[1], end)
      else out.push([start, end])
    }
  }
  return out
}

export function union(a, b) {
  return normalize([...a, ...b])
}

export function intersect(a, b) {
  const A = normalize(a)
  const B = normalize(b)
  const out = []
  for (const x of A) for (const y of B) {
    const s = Math.max(x[0], y[0])
    const e = Math.min(x[1], y[1])
    if (s <= e) out.push([s, e])
  }
  return out
}

export function subtract(a, b) {
  const A = normalize(a)
  const B = normalize(b)
  const out = []
  for (const x of A) {
    let cur = [x[0], x[1]]
    for (const y of B) {
      if (y[1] <= cur[0] || y[0] >= cur[1]) continue
      if (y[0] > cur[0]) out.push([cur[0], Math.min(y[0], cur[1])])
      cur = [Math.max(cur[0], y[1]), cur[1]]
      if (cur[0] >= cur[1]) break
    }
    if (cur[0] < cur[1]) out.push(cur)
  }
  return out
}

export function containsPoint(intervals, point) {
  for (const [s, e] of normalize(intervals)) if (point >= s && point <= e) return true
  return false
}
`

const INTERVAL_VISIBLE = `import assert from 'node:assert/strict'
import { normalize, union, containsPoint } from '../src/interval-set.mjs'

assert.deepEqual(normalize([[3, 5], [1, 3]]), [[1, 5]])
assert.deepEqual(union([[1, 2]], [[5, 6]]), [[1, 2], [5, 6]])
assert.equal(containsPoint([[0, 5]], 2), true)
console.log('visible tests passed')
`

export const INTERVAL_HIDDEN = [
  // normalize
  { fn: 'normalize', args: [[[3, 5], [1, 3]]], expected: [[1, 5]] },
  { fn: 'normalize', args: [[[0, 2], [2, 4], [5, 6]]], expected: [[0, 4], [5, 6]] },
  { fn: 'normalize', args: [[[0, 0], [1, 1]]], expected: [] },
  { fn: 'normalize', args: [[[0, 10], [2, 3], [4, 5]]], expected: [[0, 10]] },
  { fn: 'normalize', args: [[]], expected: [] },
  { fn: 'normalize', args: [[[5, 8], [1, 3], [3, 4], [10, 12], [11, 13]]], expected: [[1, 4], [5, 8], [10, 13]] },
  // union
  { fn: 'union', args: [[[3, 5]], [[1, 3]]], expected: [[1, 5]] },
  { fn: 'union', args: [[[5, 6]], [[1, 2]]], expected: [[1, 2], [5, 6]] },
  { fn: 'union', args: [[[0, 1], [10, 11]], [[1, 2], [9, 10]]], expected: [[0, 2], [9, 11]] },
  // intersect
  { fn: 'intersect', args: [[[0, 5], [10, 15]], [[3, 12]]], expected: [[3, 5], [10, 12]] },
  { fn: 'intersect', args: [[[0, 2]], [[2, 4]]], expected: [] },
  { fn: 'intersect', args: [[[0, 10]], [[2, 7], [4, 9]]], expected: [[2, 9]] },
  { fn: 'intersect', args: [[[5, 12], [0, 4]], [[1, 6], [11, 20]]], expected: [[1, 4], [5, 6], [11, 12]] },
  { fn: 'intersect', args: [[[0, 0]], [[-1, 1]]], expected: [] },
  // subtract
  { fn: 'subtract', args: [[[0, 10]], [[2, 7]]], expected: [[0, 2], [7, 10]] },
  { fn: 'subtract', args: [[[0, 10]], [[2, 3], [5, 6]]], expected: [[0, 2], [3, 5], [6, 10]] },
  { fn: 'subtract', args: [[[0, 5]], [[5, 10]]], expected: [[0, 5]] },
  { fn: 'subtract', args: [[[0, 5]], [[-1, 10]]], expected: [] },
  { fn: 'subtract', args: [[[0, 10]], [[2, 4], [3, 5]]], expected: [[0, 2], [5, 10]] },
  { fn: 'subtract', args: [[[20, 30], [0, 10]], [[5, 25]]], expected: [[0, 5], [25, 30]] },
  { fn: 'subtract', args: [[[0, 10]], [[0, 2], [4, 6], [8, 10]]], expected: [[2, 4], [6, 8]] },
  { fn: 'subtract', args: [[[0, 10]], [[-5, 15]]], expected: [] },
  { fn: 'subtract', args: [[[0, 5]], [[1, 1]]], expected: [[0, 5]] },
  // containsPoint
  { fn: 'containsPoint', args: [[[0, 5]], 0], expected: true },
  { fn: 'containsPoint', args: [[[0, 5]], 5], expected: false },
  { fn: 'containsPoint', args: [[[0, 5]], 4.999], expected: true },
  { fn: 'containsPoint', args: [[[1, 1]], 1], expected: false },
  { fn: 'containsPoint', args: [[[0, 5], [5, 10]], 5], expected: true },
  { fn: 'containsPoint', args: [[[0, 5]], -0.001], expected: false },
  { fn: 'containsPoint', args: [[], 1], expected: false },
]

export const INTERVAL_INVALID = [
  { fn: 'normalize', args: ['not-an-array'] }, { fn: 'normalize', args: [[[5, 1]]] }, { fn: 'normalize', args: [[[0, '1']]] },
  { fn: 'normalize', args: [[[0]]] }, { fn: 'normalize', args: [[[NaN, 2]]] }, { fn: 'normalize', args: [[[0, Infinity]]] },
  { fn: 'union', args: [[[0, 1]], 'x'] }, { fn: 'union', args: [[[2, 1]], []] },
  { fn: 'intersect', args: ['x', []] }, { fn: 'intersect', args: [[], [[1, 0]]] },
  { fn: 'subtract', args: [[], null] }, { fn: 'subtract', args: [[[0, 1]], [[2, 1]]] },
  { fn: 'containsPoint', args: [[[0, 5]], NaN] }, { fn: 'containsPoint', args: [[[0, 5]], '2'] }, { fn: 'containsPoint', args: [[[2, 1]], 1] },
]

export async function verifyIntervalSet(dir) {
  const file = path.join(dir, 'src', 'interval-set.mjs')
  if (!fs.existsSync(file)) return { pass: false, failures: ['src/interval-set.mjs was not found'] }
  let mod
  try { mod = await import(pathToFileURL(file).href + '?t=' + Date.now() + Math.random()) } catch (error) { return { pass: false, failures: ['load failed: ' + String(error?.message ?? error).slice(0, 200)] } }
  const fns = ['normalize', 'union', 'intersect', 'subtract', 'containsPoint']
  for (const n of fns) if (typeof mod[n] !== 'function') return { pass: false, failures: [`missing exported function ${n}`] }
  const failures = []
  const clone = (x) => JSON.parse(JSON.stringify(x))
  for (const c of INTERVAL_HIDDEN) {
    let actual; let threw = null
    try { actual = mod[c.fn](...clone(c.args)) } catch (error) { threw = String(error?.message ?? error).slice(0, 120) }
    const ok = threw === null && JSON.stringify(actual) === JSON.stringify(c.expected)
    if (!ok) { failures.push(`${c.fn}(${JSON.stringify(c.args)}) expected ${JSON.stringify(c.expected)}, got ${threw ? 'THREW ' + threw : JSON.stringify(actual)}`); if (failures.length >= 8) break }
  }
  if (failures.length < 8) for (const c of INTERVAL_INVALID) {
    let threw = false
    try { mod[c.fn](...clone(c.args)) } catch { threw = true }
    if (!threw) { failures.push(`${c.fn}(${JSON.stringify(c.args)}) should throw Error`); if (failures.length >= 8) break }
  }
  // Input immutability check
  if (failures.length < 8) {
    const a = [[3, 5], [1, 3]]; const b = [[2, 4]]; const snapA = JSON.stringify(a); const snapB = JSON.stringify(b)
    try { mod.normalize(a); mod.union(a, b); mod.intersect(a, b); mod.subtract(a, b); mod.containsPoint(a, 2) } catch { /* covered above */ }
    if (JSON.stringify(a) !== snapA || JSON.stringify(b) !== snapB) failures.push('functions mutated their input arrays')
  }
  return { pass: failures.length === 0, failures: failures.slice(0, 8) }
}

export const REPO_TASKS = [
  {
    id: 'repo-interval',
    goal: 'Fix src/interval-set.mjs in the repository so the documented half-open interval contract in README.md holds (hidden tests check the full contract, not only visible tests). Run node test/visible.test.mjs.',
    prompt: [
      'You are working in a small JavaScript repository in the current working directory.',
      'Read README.md. Run the visible test (`node test/visible.test.mjs`). The visible test only covers a small part of the contract.',
      'Fix src/interval-set.mjs so that the documented public API in README.md is fully satisfied, including validation, empty intervals, touching/overlapping merges, half-open intersection/subtraction, end-exclusive containsPoint, and not mutating inputs. Hidden acceptance tests verify the full README contract.',
      'Do not add dependencies. After fixing, reply with one word: done.',
    ].join('\n'),
    setup(dir) {
      fs.mkdirSync(path.join(dir, 'src'), { recursive: true }); fs.mkdirSync(path.join(dir, 'test'), { recursive: true })
      fs.writeFileSync(path.join(dir, 'README.md'), INTERVAL_README, 'utf8')
      fs.writeFileSync(path.join(dir, 'src', 'interval-set.mjs'), INTERVAL_BUGGY, 'utf8')
      fs.writeFileSync(path.join(dir, 'test', 'visible.test.mjs'), INTERVAL_VISIBLE, 'utf8')
      fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'interval-set-repo', type: 'module', private: true }, null, 2) + '\n', 'utf8')
    },
    verify: verifyIntervalSet,
  },
  {
    id: 'repo-bestofn',
    goal: 'Implement ADR-0094 Best-of-N executor in this Cairnline repository snapshot (new src/mission/best-of-n.js, MissionDriver.runBestOfN, AutoPilotRunner.runBestOfN); hidden tests tests/best-of-n.test.js.',
    prompt: [
      'You are working in a snapshot of the Cairnline repository in the current working directory.',
      'Read TASK.md (ADR-0094) and inspect the existing architecture in src/mission/driver.js, src/mission/worktree.js, src/autopilot/auto-runner.js and src/index.js.',
      'Implement ADR-0094: create src/mission/best-of-n.js exporting BestOfNExecutor, integrate MissionDriver.runBestOfN and AutoPilotRunner.runBestOfN, and export BestOfNExecutor from src/index.js.',
      'Keep existing behavior/tests working; do not add dependencies. Hidden acceptance tests are tests/best-of-n.test.js from the project (not present in this snapshot) and will be run with node --test after your edits.',
      'Reply with one word when finished: done.',
    ].join('\n'),
    setup(dir) {
      const arch = spawnSync('git', ['-C', REPO_ROOT, 'archive', '--format=tar', '9c4c00c'], { maxBuffer: 128 * 1024 * 1024, windowsHide: true })
      if (arch.status !== 0) throw new Error('git archive snapshot failed: ' + String(arch.stderr ?? '').slice(0, 200))
      const untar = spawnSync('tar', ['-xf', '-', '-C', dir], { input: arch.stdout, maxBuffer: 128 * 1024 * 1024, windowsHide: true })
      if (untar.status !== 0) throw new Error('tar extract snapshot failed: ' + String(untar.stderr ?? '').slice(0, 200))
      const adr = fs.readFileSync(path.join(REPO_ROOT, 'docs', 'adr', '0094-best-of-n-executor.md'), 'utf8')
      fs.writeFileSync(path.join(dir, 'TASK.md'), adr, 'utf8')
    },
    async verify(dir) {
      const hiddenSource = path.join(REPO_ROOT, 'tests', 'best-of-n.test.js')
      const hiddenTarget = path.join(dir, 'tests', 'best-of-n.test.js')
      fs.mkdirSync(path.dirname(hiddenTarget), { recursive: true })
      fs.copyFileSync(hiddenSource, hiddenTarget)
      const childEnv = { ...process.env }; delete childEnv.NODE_TEST_CONTEXT
      const r = spawnSync(process.execPath, ['--test', 'tests/best-of-n.test.js'], { cwd: dir, encoding: 'utf8', timeout: 180000, windowsHide: true, env: childEnv })
      if (r.status === 0) return { pass: true, failures: [] }
      const raw = ((r.stdout ?? '') + '\n' + (r.stderr ?? '')).split(/\r?\n/)
      const failures = []
      for (let i = 0; i < raw.length && failures.length < 14; i++) {
        const line = raw[i].trim(); if (!line) continue
        if (/✖|AssertionError|Error:|not ok|Cannot find|ERR_/.test(line)) {
          failures.push(line.slice(0, 300))
          if (/AssertionError/.test(line)) for (let j = i + 1; j < Math.min(raw.length, i + 8) && failures.length < 14; j++) { const n = raw[j].trim(); if (n && !/^at /.test(n)) failures.push(n.slice(0, 200)) }
        }
      }
      if (!failures.length) failures.push('hidden test command failed with exit ' + r.status + ': ' + ((r.stderr || r.stdout || '').trim().slice(-240)))
      return { pass: false, failures }
    },
  },
  {
    id: 'repo-guard',
    goal: 'Implement ADR-0096 sensitive-file guard hardening in this Cairnline snapshot (extended credential locations, extraPaths, ADS protection); hidden tests are the guard tests.',
    prompt: [
      'You are working in a snapshot of the Cairnline repository in the current working directory.',
      'Read TASK.md (ADR-0096, including its addenda on extraPaths and Windows NTFS ADS) and inspect src/policy/sensitive-files.js, src/policy/engine.js and src/index.js.',
      'Implement the documented sensitive-file guard hardening: extended credential locations/categories (.envrc variants, .yarnrc/.yarnrc.yml/.terraformrc/.vault-token/.my.cnf/.s3cfg, .aws config/sso cache, Azure tokens, gcloud ADC, gh hosts, container auth, keychain, browser credential stores, OS credential stores, terraform tfrc), shell/helper/subagent delegation detection, PolicyEngine/config sensitiveFiles.extraPaths, and Windows ADS suffix handling.',
      'Do not add dependencies. Hidden acceptance tests are tests/sensitive-file-guard.test.js and tests/sensitive-file-guard-hardening.test.js from the project and will be run with node --test after your edits.',
      'Reply with one word when finished: done.',
    ].join('\n'),
    setup(dir) {
      const arch = spawnSync('git', ['-C', REPO_ROOT, 'archive', '--format=tar', 'fe59b30'], { maxBuffer: 128 * 1024 * 1024, windowsHide: true })
      if (arch.status !== 0) throw new Error('git archive snapshot failed: ' + String(arch.stderr ?? '').slice(0, 200))
      const untar = spawnSync('tar', ['-xf', '-', '-C', dir], { input: arch.stdout, maxBuffer: 128 * 1024 * 1024, windowsHide: true })
      if (untar.status !== 0) throw new Error('tar extract snapshot failed: ' + String(untar.stderr ?? '').slice(0, 200))
      fs.writeFileSync(path.join(dir, 'TASK.md'), fs.readFileSync(path.join(REPO_ROOT, 'docs', 'adr', '0096-sensitive-file-guard-hardening.md'), 'utf8'), 'utf8')
    },
    async verify(dir) {
      const env = { ...process.env }; delete env.NODE_TEST_CONTEXT
      for (const name of ['sensitive-file-guard.test.js', 'sensitive-file-guard-hardening.test.js']) {
        fs.mkdirSync(path.join(dir, 'tests'), { recursive: true })
        fs.copyFileSync(path.join(REPO_ROOT, 'tests', name), path.join(dir, 'tests', name))
      }
      const r = spawnSync(process.execPath, ['--test', 'tests/sensitive-file-guard.test.js', 'tests/sensitive-file-guard-hardening.test.js'], { cwd: dir, encoding: 'utf8', timeout: 120000, windowsHide: true, env })
      if (r.status === 0) return { pass: true, failures: [] }
      const raw = ((r.stdout ?? '') + '\n' + (r.stderr ?? '')).split(/\r?\n/); const failures = []
      for (let i = 0; i < raw.length && failures.length < 12; i++) { const line = raw[i].trim(); if (!line) continue; if (/✖|AssertionError|Error:|not ok|Cannot find|ERR_/.test(line)) { failures.push(line.slice(0, 300)); if (/AssertionError/.test(line)) for (let j = i + 1; j < Math.min(raw.length, i + 6) && failures.length < 12; j++) { const n = raw[j].trim(); if (n && !/^at /.test(n)) failures.push(n.slice(0, 200)) } } }
      if (!failures.length) failures.push('hidden guard test command failed with exit ' + r.status + ': ' + ((r.stderr || r.stdout || '').trim().slice(-240)))
      return { pass: false, failures }
    },
  }
]
