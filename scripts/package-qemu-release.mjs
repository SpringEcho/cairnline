#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Build a distributable offline zip for the QEMU microVM container runtime
// (ADR-0058), extract it into a clean temp dir, verify manifest/hashes, and
// run the real guest smoke from the extracted copy. No network used at runtime.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { verifyQemuBundle } from '../src/mission/qemu-container.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'); const args = process.argv.slice(2); const arg = (n, d) => { const i = args.indexOf(n); return i >= 0 && args[i + 1] ? args[i + 1] : d }
const version = arg('--version', JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version)
const source = path.resolve(arg('--source', process.env.CAIRNLINE_QEMU_RUNTIME_DIR ?? 'D:/dsh/cairnline-runtime'))
const outDir = path.resolve(arg('--out-dir', path.join(source, 'dist'))); fs.mkdirSync(outDir, { recursive: true })
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex')
const bundleName = `cairnline-qemu-runtime-${version}-win-x64`; const staging = path.join(outDir, 'staging-' + Date.now()); const bundleDir = path.join(staging, bundleName); fs.mkdirSync(staging, { recursive: true })
const zipPath = path.join(outDir, bundleName + '.zip'); if (fs.existsSync(zipPath)) fs.rmSync(zipPath, { force: true })
try {
  let r = spawnSync(process.execPath, [path.join(root, 'scripts', 'build-qemu-offline-bundle.mjs'), '--source', source, '--out', bundleDir], { encoding: 'utf8', windowsHide: true }); if (r.status !== 0) throw new Error('bundle build failed: ' + (r.stderr || r.stdout))
  r = spawnSync('tar.exe', ['-a', '-c', '-f', zipPath, '-C', staging, bundleName], { encoding: 'utf8', windowsHide: true }); if (r.status !== 0) throw new Error('zip create failed: ' + (r.stderr || r.stdout))
  const zipSha = sha(zipPath); const extractDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cairnline-qemu-release-extract-'))
  try {
    r = spawnSync('tar.exe', ['-xf', zipPath, '-C', extractDir], { encoding: 'utf8', windowsHide: true }); if (r.status !== 0) throw new Error('zip extract failed: ' + (r.stderr || r.stdout))
    const extractedBundle = path.join(extractDir, bundleName); const verify = verifyQemuBundle(extractedBundle); if (!verify.ok) throw new Error('extracted bundle verification failed: ' + verify.errors.join('; '))
    const smokeOut = path.join(root, 'evals', 'reports', 'm3-qemu-release-smoke.json')
    r = spawnSync(process.execPath, [path.join(root, 'scripts', 'm3-qemu-container-smoke.mjs'), '--runtime-dir', extractedBundle, '--out', smokeOut], { encoding: 'utf8', windowsHide: true, timeout: 120000 }); if (r.status !== 0) throw new Error('smoke from extracted release failed: ' + (r.stderr || r.stdout || '').slice(-800))
    const smoke = JSON.parse(fs.readFileSync(smokeOut, 'utf8'))
    const report = { generatedAt: new Date().toISOString(), pass: Boolean(smoke.pass), format: 'cairnline-qemu-runtime-release-v1', version, platform: 'windows-x64', artifact: { zipPath, bytes: fs.statSync(zipPath).size, sha256: zipSha, extractedDirName: bundleName }, verifiedExtracted: verify.ok, smoke: { pass: smoke.pass, checks: smoke.checks, guest: smoke.runtime?.guest, mission: smoke.mission?.status }, note: 'Offline runtime zip built from provisioned QEMU/Alpine assets; extracted to clean temp dir and booted real microVM without network/Docker/WSL. Release artifact is outside git.' }
    fs.writeFileSync(path.join(outDir, 'cairnline-qemu-runtime-release.json'), JSON.stringify(report, null, 2) + '\n', 'utf8'); fs.writeFileSync(path.join(outDir, 'cairnline-qemu-runtime-release.sha256'), `${zipSha}  ${bundleName}.zip\n`, 'utf8')
    console.log(JSON.stringify(report, null, 2)); if (!report.pass) process.exitCode = 1
  } finally { try { fs.rmSync(extractDir, { recursive: true, force: true }) } catch {} }
} finally { try { fs.rmSync(staging, { recursive: true, force: true }) } catch {} }
