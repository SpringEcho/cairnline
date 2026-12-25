import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const workflowPath = path.join(root, '.github', 'workflows', 'm4-benchmark.yml')
const text = fs.readFileSync(workflowPath, 'utf8')

function workflowSteps(source) {
  const lines = source.replace(/\r\n/g, '\n').split('\n')
  const steps = []
  let cur = null
  for (const line of lines) {
    if (/^      - /.test(line)) { if (cur) steps.push(cur); cur = { lines: [line] } }
    else if (cur) cur.lines.push(line)
  }
  if (cur) steps.push(cur)
  return steps.map((s) => ({ lines: s.lines, label: (s.lines.find((l) => /\bname:/.test(l)) || s.lines[0]).trim() }))
}

test('M4 benchmark workflow: nightly schedule + manual dispatch with secret preflight and graceful skip', () => {
  assert.match(text, /^on:\s*$/m, 'on block present')
  assert.match(text, /^\s{2}workflow_dispatch:\s*$/m, 'manual dispatch trigger')
  assert.match(text, /^\s{2}schedule:\s*$/m, 'schedule trigger')
  assert.match(text, /cron:\s*'17 18 \* \* \*'/, 'nightly cron UTC 18:17')
  const steps = workflowSteps(text)
  assert.ok(steps.length >= 17, `expected >=17 steps, got ${steps.length}`)
  const preflight = steps.find((s) => s.lines.some((l) => /id:\s*secret\b/.test(l)))
  assert.ok(preflight, 'secret preflight step exists')
  assert.ok(preflight.lines.some((l) => /DEEPSEEK_API_KEY:\s*\$\{\{\s*secrets\.DEEPSEEK_API_KEY\s*\}\}/.test(l)), 'preflight receives the secret via env')
  assert.ok(preflight.lines.some((l) => l.includes('has_key=true')), 'preflight writes has_key=true')
  assert.ok(preflight.lines.some((l) => l.includes('has_key=false')), 'preflight writes has_key=false')
  assert.ok(preflight.lines.some((l) => l.includes('$env:GITHUB_OUTPUT')), 'preflight writes GITHUB_OUTPUT')
  assert.ok(preflight.lines.some((l) => l.includes('::notice')), 'missing-secret notice present')
  const exempt = new Set(['actions/checkout@v5', 'actions/setup-node@v5'])
  for (const step of steps) {
    const first = step.lines[0]
    const isCheckout = first.includes('actions/checkout@v5')
    if (isCheckout || step.label.includes('Check DEEPSEEK_API_KEY secret')) continue
    const isUpload = step.label.includes('Upload benchmark artifacts')
    if (isUpload) {
      assert.ok(step.lines.some((l) => /if:\s*always\(\)/.test(l)), 'upload runs always')
      continue
    }
    assert.ok(step.lines.some((l) => /if:\s*steps\.secret\.outputs\.has_key == 'true'/.test(l)), `step is guarded by secret preflight: ${step.label}`)
    assert.ok(!exempt.has(first.trim().replace(/^- /, '')), 'setup-node should also be guarded')
  }
  for (const step of steps) {
    for (const line of step.lines) if (/^\s+if:/.test(line)) assert.ok(!/\bsecrets\./.test(line), `if expressions must not reference secrets directly: ${line.trim()}`)
  }
  for (const stage of ['Stage-1 real task A/B', 'Stage-2 real task A/B', 'Stage-3 real task A/B', 'Stage-4 security-policy real A/B', 'Stage-4 long-context/compaction real A/B', 'Aggregate stage-4 benchmark categories', 'Gate stage-4 summary against frozen baseline']) {
    assert.ok(steps.some((s) => s.label.includes(stage)), `step present: ${stage}`)
  }
})
