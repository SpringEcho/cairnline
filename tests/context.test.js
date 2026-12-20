// SPDX-License-Identifier: MIT
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { TokenEstimator, UsageCalibrator, cjkAwareCount, naiveCount, isCjkCodePoint } from '../src/context/tokenizer.js'
import { searchTools, selectToolsForQuery, queryTerms, activeToolEntries } from '../src/context/tool-catalog.js'
import { compactSkillCatalog, selectSkills, renderCompactSkillIndex } from '../src/context/skills.js'
import { compactSkillCatalogMessages, renderCompactSkillCatalogText } from '../src/context/skill-catalog.js'
import { AdaptiveCalibration } from '../src/context/calibration.js'

test('cjkAwareCount charges CJK characters far above chars/4 and keeps ASCII reasonable', () => {
  const zh = '持久任务运行时'
  assert.equal(cjkAwareCount(zh), zh.length)
  assert.equal(naiveCount(zh), Math.ceil(zh.length / 4))
  const en = 'a durable mission runtime for agents'
  assert.equal(cjkAwareCount(en), Math.ceil(en.length / 4))
  assert.equal(cjkAwareCount(''), 0)
  assert.equal(isCjkCodePoint('中'.codePointAt(0)), true)
  assert.equal(isCjkCodePoint('A'.codePointAt(0)), false)
})

test('request estimate includes system, messages and tool schemas', () => {
  const estimator = new TokenEstimator()
  const est = estimator.estimateRequest({
    provider: 'p', model: 'm', system: 'You are a careful assistant.',
    messages: [{ role: 'user', content: 'hello' }, { role: 'assistant', content: [{ type: 'text', text: 'hi' }, { type: 'tool-call', name: 'read', arguments: { path: 'a' } }] }],
    tools: [{ name: 'read', description: 'Read a file', parameters: { type: 'object', properties: { path: { type: 'string' } } } }],
  })
  assert.equal(est.method, 'cjk-aware-v1')
  assert.equal(est.route, 'p/m')
  assert.ok(est.systemTokens > 0)
  assert.ok(est.messagesTokens > 0)
  assert.ok(est.toolsTokens > 0)
  assert.equal(est.promptTokens, est.systemTokens + est.messagesTokens + est.toolsTokens)
})

test('registered tokenizer adapters take precedence for matching routes', () => {
  const estimator = new TokenEstimator()
  const off = estimator.registerAdapter({ id: 'fake', supports: (route) => route === 'p/exact', countText: (text) => text.length * 2 })
  assert.equal(estimator.estimateText('abc', 'p/exact'), 6)
  assert.equal(estimator.estimateText('abc', 'p/other'), 1)
  assert.equal(estimator.estimateRequest({ provider: 'p', model: 'exact', messages: [{ role: 'user', content: 'abc' }] }).method, 'adapter')
  off()
  assert.equal(estimator.estimateText('abc', 'p/exact'), 1)
})

test('usage calibrator reports error statistics per route', () => {
  const calibrator = new UsageCalibrator()
  calibrator.record({ route: 'p/m', estimatedPrompt: 100, actualPrompt: 110 })
  calibrator.record({ route: 'p/m', estimatedPrompt: 200, actualPrompt: 190 })
  calibrator.record({ route: 'q/n', estimatedPrompt: 50, actualPrompt: 100 })
  const stats = calibrator.stats('p/m')
  assert.equal(stats.count, 2)
  assert.equal(stats.meanAbsError, 10)
  assert.equal(stats.maxAbsError, 10)
  assert.equal(stats.meanRatio, (100 / 110 + 200 / 190) / 2)
  assert.equal(calibrator.stats('none').count, 0)
})

test('tool search ranks name matches above description matches and supports CJK bigrams', () => {
  const catalog = [
    { name: 'read', description: 'Read a file' },
    { name: 'pwsh', description: 'Run PowerShell commands' },
    { name: 'godot_deploy', description: 'Deploy a Godot game export' },
    { name: 'kinocut_render', description: '剪辑视频并渲染成片' },
    { name: 'video_trim', description: '剪掉视频开头和结尾' },
  ]
  assert.ok(queryTerms('deploy the game').includes('deploy'))
  const results = searchTools(catalog, 'deploy godot', { limit: 3 })
  assert.equal(results[0].name, 'godot_deploy')
  const cjk = searchTools(catalog, '把视频剪辑渲染一下', { limit: 5 })
  assert.ok(cjk.some((r) => r.name === 'kinocut_render'))
  assert.equal(searchTools(catalog, 'zzzz-nothing', {}).length, 0)
})

test('selectToolsForQuery keeps core tools and adds only relevant hidden tools', () => {
  const catalog = [
    { name: 'read', description: 'Read a file' }, { name: 'pwsh', description: 'Run PowerShell' },
    { name: 'godot_deploy', description: 'Deploy a Godot game export' },
    { name: 'kinocut_render', description: '剪辑视频并渲染成片' },
  ]
  const selected = selectToolsForQuery(catalog, '剪辑视频渲染', { core: ['read', 'pwsh', 'missing-tool'], limit: 2 })
  assert.ok(selected.includes('read') && selected.includes('pwsh'))
  assert.ok(selected.includes('kinocut_render'))
  assert.ok(!selected.includes('godot_deploy'))
  assert.ok(!selected.includes('missing-tool'))
  // Empty query exposes core only.
  assert.deepEqual(selectToolsForQuery(catalog, '', { core: ['read'] }), ['read'])
  assert.deepEqual(activeToolEntries(catalog, ['read', 'nope']).map((t) => t.name), ['read'])
  assert.equal(selected.length, new Set(selected).size)
})

test('skill helpers compact descriptions and rank by task query', () => {
  const long = '很长的一段技能描述，'.repeat(30)
  const skills = [
    { name: 'godot-dev', description: 'Godot 4 开发与调试指南' },
    { name: 'literary-editor', description: '文学编辑与稿件分析' },
    { name: 'giant', description: long },
  ]
  const compact = compactSkillCatalog(skills, { maxDescriptionLength: 20 })
  assert.equal(compact[2].truncated, true)
  assert.ok(compact[2].description.length <= 20)
  assert.equal(compact[0].truncated, false)
  const matched = selectSkills(skills, '帮我调试 Godot 场景', { limit: 1 })
  assert.deepEqual(matched.map((s) => s.name), ['godot-dev'])
  const index = renderCompactSkillIndex(skills, { maxDescriptionLength: 16 })
  assert.ok(index.includes('- godot-dev: '))
  assert.ok(!index.includes(long))
})

test('skill catalog messages are compacted without touching source entries or non-catalog messages', () => {
  const long = '这是一段很长的技能描述，用于测试技能目录压缩。'.repeat(40)
  const entries = [
    { name: 'alpha-skill', description: long },
    { name: 'beta-skill', description: 'A short English description for a beta skill.' },
  ]
  const originalText = `<system-reminder>\n<available_skills>\n- alpha-skill: ${long}\n- beta-skill: ${entries[1].description}\n</available_skills>\n</system-reminder>`
  const catalog = { id: 'm1', role: 'user', content: [{ type: 'text', text: originalText }], source: { kind: 'skill-catalog', form: 'catalog', entries } }
  const other = { id: 'm2', role: 'user', content: [{ type: 'text', text: 'hello' }], source: { kind: 'user' } }
  const messages = [other, catalog]
  const out = compactSkillCatalogMessages(messages, { maxDescriptionLength: 40 })
  assert.notEqual(out, messages)
  assert.equal(out[0], other)
  assert.notEqual(out[1], catalog)
  assert.equal(out[1].id, catalog.id)
  assert.equal(out[1].source, catalog.source, 'source metadata/entries stay intact for digest and loading')
  const text = out[1].content[0].text
  assert.ok(text.includes('<available_skills>'))
  assert.ok(text.includes('- alpha-skill: '))
  assert.ok(text.includes('- beta-skill: A short English description'))
  assert.ok(!text.includes(long), 'full long description is not model-visible')
  assert.ok(text.length < originalText.length)
  // Same input twice stays stable; non-catalog-only decisions keep identity.
  assert.deepEqual(compactSkillCatalogMessages(out, { maxDescriptionLength: 40 }), out)
  const untouched = compactSkillCatalogMessages([other], { maxDescriptionLength: 40 })
  assert.equal(untouched[0], other)
  assert.equal(untouched, untouched)
  // Empty catalogs and renders that would not shrink stay untouched.
  assert.match(renderCompactSkillCatalogText(entries, { maxDescriptionLength: 40, incomplete: true }), /incomplete/)
  const emptyCatalog = { ...catalog, source: { kind: 'skill-catalog', form: 'catalog', entries: [] } }
  assert.equal(compactSkillCatalogMessages([emptyCatalog], { maxDescriptionLength: 40 })[0], emptyCatalog)
})

test('adaptive calibration warms up, applies rolling median, clamps and persists ratios only', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cairnline-calibration-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'token-calibration.json')
  const calibration = new AdaptiveCalibration({ file, window: 5, minSamples: 3, clampMin: 0.5, clampMax: 2.0 })
  const route = 'p/m'
  const purpose = 'conversation'
  assert.equal(calibration.factor(route, purpose), 1)
  calibration.observe(route, purpose, 100, 110)
  calibration.observe(route, purpose, 100, 112)
  assert.equal(calibration.factor(route, purpose), 1, 'still below minSamples')
  calibration.observe(route, purpose, 100, 108)
  assert.equal(calibration.factor(route, purpose), 1.1)
  assert.equal(calibration.adjust(route, purpose, 200), 220)
  // Rolling window of 5: feed extreme ratios; median shifts but is clamped.
  calibration.observe(route, purpose, 100, 1000)
  calibration.observe(route, purpose, 100, 1200)
  calibration.observe(route, purpose, 100, 1400)
  assert.ok(calibration.factor(route, purpose) <= 2.0)
  assert.ok(calibration.factor(route, purpose) >= 0.5)
  // Persisted file contains only numeric ratios, no prompts; a new instance reloads it.
  const raw = fs.readFileSync(file, 'utf8')
  assert.ok(raw.includes('ratios'))
  assert.ok(!raw.includes('secret prompt'))
  const reopened = new AdaptiveCalibration({ file, window: 5, minSamples: 3, clampMin: 0.5, clampMax: 2.0 })
  assert.deepEqual(reopened.factor(route, purpose), calibration.factor(route, purpose))
  assert.equal(reopened.groups.get('conversation|p/m').length, 5)
  // Corrupt cache falls back to an empty calibration without throwing.
  const corruptFile = path.join(dir, 'corrupt.json')
  fs.writeFileSync(corruptFile, '{not json', 'utf8')
  const fallback = new AdaptiveCalibration({ file: corruptFile })
  assert.equal(fallback.factor(route, purpose), 1)
  assert.equal(fallback.adjust(route, purpose, 0), 0)
})
