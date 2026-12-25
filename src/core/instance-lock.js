// SPDX-License-Identifier: MIT
// M3 general single-writer instance lock (ADR-0063, ADR-0084). One directory
// lock per Cairnline dataDir/lock root protects MissionRuntime events, budget
// ledger and mission registry from concurrent writers. A fencing token +
// heartbeat mtime supports crash recovery; same-process plugin hot reload
// adopts the lock safely (samePidTakeover). Handles held by this process are
// released on normal process exit; a lost/taken-over handle throws
// INSTANCE_LOCK_LOST from assertHeld()/heartbeat() so upper layers can refuse
// to write with a stale fencing token.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'

export const INSTANCE_LOCKED_CODE = 'INSTANCE_LOCKED'
export const INSTANCE_LOCK_LOST_CODE = 'INSTANCE_LOCK_LOST'

// Handles currently owned by this process, keyed by lockPath. A later
// same-pid takeover replaces the entry; the superseded handle no longer owns
// the lock and its release() becomes a no-op.
const heldHandles = new Map()
let exitHookInstalled = false

function rememberHandle(handle) {
  heldHandles.set(handle.lockPath, handle)
  if (!exitHookInstalled) {
    exitHookInstalled = true
    process.once('exit', () => { for (const h of [...heldHandles.values()]) { try { h.release() } catch { /* best effort */ } } })
  }
}

function forgetHandle(handle) {
  if (heldHandles.get(handle.lockPath) === handle) heldHandles.delete(handle.lockPath)
}

/** Release every instance lock still owned by this process. Returns the count released. */
export function releaseAllInstanceLocks() {
  let released = 0
  for (const h of [...heldHandles.values()]) { try { if (h.release()) released++ } catch { /* best effort */ } }
  heldHandles.clear()
  return released
}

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
  // Owner metadata is rewritten atomically (tmp + rename) so a concurrent
  // heartbeat reader never observes a half-written owner.json and mistakes a
  // live lock for a released one.
  const writeOwner = () => {
    const tmp = `${ownerPath}.${process.pid}.${crypto.randomUUID().slice(0, 8)}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(owner) + '\n', 'utf8')
    fs.renameSync(tmp, ownerPath)
  }
  const makeHandle = () => {
    let released = false
    const readOwner = () => { try { return JSON.parse(fs.readFileSync(ownerPath, 'utf8')) } catch { return null } }
    const owns = () => { const cur = readOwner(); return Boolean(cur && cur.token === token) }
    const handle = {
      lockPath, ownerPath, token, fencingToken: token, pid,
      heartbeat() { if (!owns()) return false; owner.heartbeatAt = now(); try { writeOwner() } catch { return false } try { const t = new Date(now()); fs.utimesSync(lockPath, t, t) } catch {} return true },
      assertHeld() { if (!owns()) { const e = new Error('instance lock no longer held'); e.code = INSTANCE_LOCK_LOST_CODE; throw e } return true },
      release() { if (released) return false; released = true; forgetHandle(handle); if (!owns()) return false; try { fs.rmSync(lockPath, { recursive: true, force: true }) } catch {} return true },
      get released() { return released }, owns,
    }
    return handle
  }
  // mkdir is the atomic acquisition primitive; owner.json is created inside the
  // freshly-exclusive directory via tmp+rename so readers never see partial JSON.
  const tryCreate = () => { try { fs.mkdirSync(lockPath); writeOwner(); return true } catch (e) { if (e.code === 'EEXIST') return false; throw e } }
  if (tryCreate()) { const h = makeHandle(); rememberHandle(h); return h }
  let existing = null; try { existing = JSON.parse(fs.readFileSync(ownerPath, 'utf8')) } catch { existing = null }
  let mtime = 0; try { mtime = fs.statSync(lockPath).mtimeMs } catch {}
  const stale = now() - mtime > staleMs
  // Same-pid takeover is only safe when the holder is this very process: a
  // live process never shares our pid, so existing.pid === pid means either an
  // in-process hot reload (old handle superseded) or pid reuse after a crash.
  const samePid = options.samePidTakeover === true && existing && existing.pid === pid
  if (stale || samePid) {
    try { fs.rmSync(lockPath, { recursive: true, force: true }) } catch {}
    if (tryCreate()) { const h = makeHandle(); rememberHandle(h); return h }
  }
  const e = new Error(`cairnline dataDir is already locked by another writer${existing ? ` (pid ${existing.pid}, acquired ${existing.acquiredAt})` : ''}`)
  e.code = INSTANCE_LOCKED_CODE; e.owner = existing; e.lockPath = lockPath; throw e
}

export function readInstanceLock(options = {}) {
  const base = options.lockDir ?? path.join(path.resolve(options.dataDir ?? '.'), '.locks'); const lockPath = path.join(base, `${options.name ?? 'instance'}.lock`); try { return JSON.parse(fs.readFileSync(path.join(lockPath, 'owner.json'), 'utf8')) } catch { return null }
}
