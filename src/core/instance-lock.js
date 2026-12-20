// SPDX-License-Identifier: MIT
// M3 general single-writer instance lock (ADR-0063). One directory lock per
// Cairnline dataDir protects MissionRuntime events, budget ledger and mission
// registry from concurrent writers. A fencing token + heartbeat mtime supports
// crash recovery; same-process plugin hot reload adopts the lock safely.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'

export const INSTANCE_LOCKED_CODE = 'INSTANCE_LOCKED'

/**
 * @param {{dataDir?: string, lockDir?: string, name?: string, pid?: number, now?: ()=>number, staleMs?: number, samePidTakeover?: boolean}} options
 */
export function acquireInstanceLock(options = {}) {
  const now = typeof options.now === 'function' ? options.now : Date.now
  const name = options.name ?? 'instance'; const pid = options.pid ?? process.pid
  const staleMs = Number.isFinite(options.staleMs) ? options.staleMs : 120000
  const base = options.lockDir ?? path.join(path.resolve(options.dataDir ?? '.'), '.locks'); const lockPath = path.join(base, `${name}.lock`); const ownerPath = path.join(lockPath, 'owner.json')
  fs.mkdirSync(base, { recursive: true })
  const token = crypto.randomUUID(); const owner = { token, pid, hostname: os.hostname(), acquiredAt: now(), heartbeatAt: now(), purpose: 'cairnline-single-writer' }
  const makeHandle = () => {
    let released = false
    const readOwner = () => { try { return JSON.parse(fs.readFileSync(ownerPath, 'utf8')) } catch { return null } }
    const owns = () => { const cur = readOwner(); return Boolean(cur && cur.token === token) }
    return {
      lockPath, ownerPath, token, fencingToken: token,
      heartbeat() { if (!owns()) return false; owner.heartbeatAt = now(); fs.writeFileSync(ownerPath, JSON.stringify(owner) + '\n', 'utf8'); try { const t = new Date(now()); fs.utimesSync(lockPath, t, t) } catch {} return true },
      assertHeld() { if (!owns()) { const e = new Error('instance lock no longer held'); e.code = 'INSTANCE_LOCK_LOST'; throw e } return true },
      release() { if (released) return false; released = true; if (!owns()) return false; try { fs.rmSync(lockPath, { recursive: true, force: true }) } catch {} return true },
      get released() { return released }, owns,
    }
  }
  const tryCreate = () => { try { fs.mkdirSync(lockPath); fs.writeFileSync(ownerPath, JSON.stringify(owner) + '\n', 'utf8'); return true } catch (e) { if (e.code === 'EEXIST') return false; throw e } }
  if (tryCreate()) return makeHandle()
  let existing = null; try { existing = JSON.parse(fs.readFileSync(ownerPath, 'utf8')) } catch { existing = null }
  let mtime = 0; try { mtime = fs.statSync(lockPath).mtimeMs } catch {}
  const stale = now() - mtime > staleMs
  const samePid = options.samePidTakeover === true && existing && existing.pid === pid
  if (stale || samePid) {
    try { fs.rmSync(lockPath, { recursive: true, force: true }) } catch {}
    if (tryCreate()) return makeHandle()
  }
  const e = new Error(`cairnline dataDir is already locked by another writer${existing ? ` (pid ${existing.pid}, acquired ${existing.acquiredAt})` : ''}`)
  e.code = INSTANCE_LOCKED_CODE; e.owner = existing; e.lockPath = lockPath; throw e
}

export function readInstanceLock(options = {}) {
  const base = options.lockDir ?? path.join(path.resolve(options.dataDir ?? '.'), '.locks'); const lockPath = path.join(base, `${options.name ?? 'instance'}.lock`); try { return JSON.parse(fs.readFileSync(path.join(lockPath, 'owner.json'), 'utf8')) } catch { return null }
}
