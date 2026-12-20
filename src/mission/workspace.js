// SPDX-License-Identifier: MIT
// M2 workspace checkpoint verification (ADR-0020): verify a checkpoint's
// workspaceCommit resolves to a commit object in a local git repository.
// No network access; arguments are passed to `git cat-file -e` as an argv item.

import { spawnSync } from 'node:child_process'

function safeCommitish(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 256 && !value.startsWith('-') && !/[\s\0]/.test(value)
}

/** Verify `commit` resolves to a commit object in `workspaceDir`. */
export function verifyGitCommit(workspaceDir, commit, { timeoutMs = 5000, git = 'git' } = {}) {
  if (!workspaceDir || !safeCommitish(commit)) return false
  const result = spawnSync(git, ['-C', String(workspaceDir), 'cat-file', '-e', `${commit}^{commit}`], {
    stdio: 'ignore', timeout: timeoutMs, windowsHide: true,
  })
  return result.status === 0
}

/** Resolve HEAD commit hash for a workspace, or null if unavailable. */
export function resolveGitHead(workspaceDir, { timeoutMs = 5000, git = 'git' } = {}) {
  if (!workspaceDir) return null
  const result = spawnSync(git, ['-C', String(workspaceDir), 'rev-parse', '--verify', 'HEAD^{commit}'], {
    encoding: 'utf8', timeout: timeoutMs, windowsHide: true,
  })
  if (result.status !== 0) return null
  const hash = (result.stdout || '').trim()
  return /^[a-f0-9]{40,64}$/i.test(hash) ? hash : null
}

/** Build a MissionRuntime `workspaceVerifier(commit) -> boolean`. */
export function workspaceVerifier(workspaceDir, options = {}) {
  return (commit) => verifyGitCommit(workspaceDir, commit, options)
}
