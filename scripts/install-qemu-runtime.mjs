#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Offline install of the QEMU microVM runtime zip into Cairnline's install/data
// runtime dir (ADR-0065). No network, no admin: verify zip SHA-256 if a sibling
// .sha256 exists, extract to staging, verifyQemuBundle(manifest assets), then
// atomically replace <target>. Used by the release installer and clean-room test.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { verifyQemuBundle } from '../src/mission/qemu-container.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'); const args = process.argv.slice(2); const arg = (n, d) => { const i = args.indexOf(n); return i >= 0 && args[i + 1] ? args[i + 1] : d }
const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version
const defaultZip = `D:/dsh/cairnline-runtime/dist/cairnline-qemu-runtime-0.3.0-alpha.0-win-x64.zip`
const zipPath = path.resolve(arg('--zip', defaultZip)); const dshHome = process.env.DSH_HOME || path.join(os.homedir(), '.dsh'); const target = path.resolve(arg('--target', path.join(dshHome, 'cairnline', 'runtime', 'qemu-container')))
if (!fs.existsSync(zipPath)) throw new Error(`release zip not found: ${zipPath}`)
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex'); const zipSha = sha(zipPath); const shaFile = zipPath.replace(/\.zip$/i, '.sha256')
if (fs.existsSync(shaFile)) { const expected = fs.readFileSync(shaFile, 'utf8').trim().split(/\s+/)[0]; if (expected !== zipSha) throw new Error(`zip sha256 mismatch: expected ${expected}, got ${zipSha}`) }
const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'cairnline-qemu-install-')); const extract = path.join(staging, 'extract'); fs.mkdirSync(extract)
try {
  let r = spawnSync('tar.exe', ['-xf', zipPath, '-C', extract], { encoding: 'utf8', windowsHide: true }); if (r.status !== 0) throw new Error('zip extract failed: ' + (r.stderr || r.stdout))
  const entries = fs.readdirSync(extract); const bundleName = entries.find((n) => fs.existsSync(path.join(extract, n, 'manifest.json'))); if (!bundleName) throw new Error('release zip contains no bundle directory with manifest.json')
  const bundleDir = path.join(extract, bundleName); const verify = verifyQemuBundle(bundleDir); if (!verify.ok) throw new Error('bundle verification failed: ' + verify.errors.join('; '))
  fs.mkdirSync(path.dirname(target), { recursive: true }); const backup = target + '.bak-' + Date.now(); const hadTarget = fs.existsSync(target); if (hadTarget) fs.renameSync(target, backup)
  try { fs.cpSync(bundleDir, target, { recursive: true, force: true }); fs.writeFileSync(path.join(target, 'installed.json'), JSON.stringify({ format: 'cairnline-qemu-install-v1', installedAt: new Date().toISOString(), zipPath, zipSha256: zipSha, bundleManifest: verify.manifest, target }, null, 2) + '\n', 'utf8'); const post = verifyQemuBundle(target); if (!post.ok) throw new Error('installed bundle verification failed: ' + post.errors.join('; ')); if (hadTarget) fs.rmSync(backup, { recursive: true, force: true }) } catch (e) { try { fs.rmSync(target, { recursive: true, force: true }); if (hadTarget && fs.existsSync(backup)) fs.renameSync(backup, target) } catch {} ; throw e }
  const report = { installed: true, target, zipSha256: zipSha, bundleFormat: verify.manifest.format, assets: Object.keys(verify.manifest.assets ?? {}), offline: true, networkUsed: false, adminRequired: false }; console.log(JSON.stringify(report, null, 2))
} finally { try { fs.rmSync(staging, { recursive: true, force: true }) } catch {} }
