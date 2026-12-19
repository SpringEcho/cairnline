// SPDX-License-Identifier: MIT
// Minimal deterministic evaluation harness for M1. Fixtures compare a naive
// ("baseline") behavior with Cairnline's behavior and assert the expected
// outcome. Output is a reproducible JSON + Markdown report.

/**
 * @typedef {{ id: string, title: string, run: () => Promise<{pass: boolean, baseline: string, cairnline: string, note?: string}> }} EvalFixture
 * @typedef {{ name: string, version?: string, fixtures: EvalFixture[] }} EvalSuite
 */

/**
 * @param {EvalSuite} suite
 * @param {{now?: () => number}} [options]
 */
export async function runSuite(suite, options = {}) {
  const now = options.now ?? Date.now
  const startedAt = now()
  const results = []
  for (const fixture of suite.fixtures) {
    const t0 = now()
    try {
      const outcome = await fixture.run()
      results.push({
        id: fixture.id, title: fixture.title, passed: outcome.pass === true,
        baseline: String(outcome.baseline), cairnline: String(outcome.cairnline),
        ...(outcome.note ? { note: outcome.note } : {}), durationMs: now() - t0,
      })
    } catch (error) {
      results.push({
        id: fixture.id, title: fixture.title, passed: false,
        baseline: '', cairnline: '', error: error?.message ?? String(error), durationMs: now() - t0,
      })
    }
  }
  const passed = results.filter((r) => r.passed).length
  return {
    suite: suite.name, version: suite.version ?? '0.1.0',
    startedAt, durationMs: now() - startedAt,
    summary: { total: results.length, passed, failed: results.length - passed },
    fixtures: results,
  }
}

/** @param {Awaited<ReturnType<typeof runSuite>>} report */
export function renderMarkdown(report) {
  const lines = [
    `# Cairnline eval report — ${report.suite}`,
    '',
    `- version: ${report.version}`,
    `- fixtures: ${report.summary.total} (passed ${report.summary.passed}, failed ${report.summary.failed})`,
    `- duration: ${report.durationMs} ms`,
    '',
    '| Fixture | Baseline | Cairnline | Result |',
    '|---|---|---|---|',
  ]
  for (const f of report.fixtures) {
    const result = f.error ? `ERROR: ${f.error}` : (f.passed ? 'PASS' : 'FAIL')
    lines.push(`| ${f.id} — ${f.title} | ${escapeCell(f.baseline)} | ${escapeCell(f.cairnline)} | ${escapeCell(result)} |`)
  }
  const notes = report.fixtures.filter((f) => f.note)
  if (notes.length > 0) {
    lines.push('', '## Notes', '')
    for (const f of notes) lines.push(`- **${f.id}**: ${f.note}`)
  }
  lines.push('')
  return lines.join('\n')
}

function escapeCell(value) {
  return String(value ?? '').replaceAll('|', '\\|').replace(/\r?\n/g, ' ')
}
