#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Dependency-free static checks: syntax-check every JS module, validate JSON
// manifests/locales, and verify bundle metadata files exist.

import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const problems = []
const files = []

function walk(dir) {
  if (!fs.existsSync(dir)) return
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === '.tmp-dsh-home' || entry.name === '.tmp-tests') continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(full)
    else if (/\.(mjs|js)$/.test(entry.name)) files.push(full)
  }
}

for (const dir of ['src', 'tests', 'scripts', 'evals']) walk(path.join(root, dir))

for (const file of files) {
  const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' })
  if (result.status !== 0) problems.push(`syntax: ${path.relative(root, file)}\n${result.stderr}`)
}

for (const jsonFile of ['package.json', 'locale/en.json', 'locale/zh.json']) {
  try { JSON.parse(fs.readFileSync(path.join(root, jsonFile), 'utf8')) } catch (error) { problems.push(`json: ${jsonFile}: ${error.message}`) }
}

const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
const required = ['src/index.js', 'src/config.js', 'cordis.patch.yml', 'icon.svg', 'LICENSE', 'README.md', 'locale/en.json', 'locale/zh.json', 'docs/DETAIL.md']
for (const rel of required) if (!fs.existsSync(path.join(root, rel))) problems.push(`missing: ${rel}`)
if (pkg.dsh?.bundle?.patch !== './cordis.patch.yml') problems.push('package.json: dsh.bundle.patch must point to ./cordis.patch.yml')
if (pkg.license !== 'MIT') problems.push('package.json: license must be MIT')
if (pkg.type !== 'module') problems.push('package.json: type must be module')
for (const moduleExport of ['src/index.js', 'src/config.js', 'cordis.patch.yml', 'docs/DETAIL.md']) {
  if (!(pkg.files ?? []).some((f) => moduleExport === f || moduleExport.startsWith(f.replace(/\/$/, '') + '/'))) problems.push(`package.json files[] misses ${moduleExport}`)
}

if (problems.length > 0) {
  console.error(problems.join('\n\n'))
  process.exit(1)
}
console.log(`check ok: ${files.length} JS modules, manifests and required bundle files verified`)
