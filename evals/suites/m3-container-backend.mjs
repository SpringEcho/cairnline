// SPDX-License-Identifier: MIT
// M3 container backend probe / explicit blocked fixtures (ADR-0036).
import { ContainerBackend, probeContainerRuntime, CONTAINER_BLOCKED_CODE } from '../../src/mission/container.js'

export default {
  name: 'm3-container-backend', version: '0.1.0',
  fixtures: [
    {
      id: 'container-probe-fallback',
      title: 'probeContainerRuntime selects first available candidate and reports version',
      async run() {
        const calls = []; const runner = (command, args) => { calls.push({ command, args }); return command === 'podman' ? { status: 0, stdout: 'podman version 5.2.0\n' } : { status: 1, stdout: '' } }
        const r = probeContainerRuntime({ runner, candidates: ['docker', 'podman'] })
        const pass = r.available === true && r.blocked === false && r.runtime === 'podman' && r.version === 'podman version 5.2.0' && r.code === null && calls.map((c) => c.command).join(',') === 'docker,podman' && calls.every((c) => JSON.stringify(c.args) === JSON.stringify(['--version'])) && r.checked.length === 1
        return { pass, baseline: 'no runtime capability detection', cairnline: `runtime=${r.runtime}; version=${r.version}; checked=${r.checked.map((c) => c.command).join(',')}` }
      },
    },
    {
      id: 'container-probe-blocked',
      title: 'No runtime produces explicit blocked code/reason rather than silent in-place fallback',
      async run() {
        const r = probeContainerRuntime({ runner: () => ({ status: 127, stdout: '', error: { code: 'ENOENT' } }), candidates: ['docker', 'podman'] })
        const pass = r.available === false && r.blocked === true && r.code === CONTAINER_BLOCKED_CODE && r.runtime === null && r.checked.length === 2 && /refusing silent in-place fallback/.test(r.reason)
        return { pass, baseline: 'missing container runtime silently falls back to in-place', cairnline: `blocked=${r.blocked}; code=${r.code}; checked=${r.checked.map((c) => c.command + ':' + c.error).join(',')}` }
      },
    },
    {
      id: 'container-backend-require-blocks',
      title: 'ContainerBackend.requireOrBlock throws structured blocked error carrying image/required status',
      async run() {
        const backend = new ContainerBackend({ candidates: ['docker'], runner: () => ({ status: 1, stdout: '' }), image: 'cairnline/worker:0.3', required: true })
        const status = backend.status(); let errOk = false
        try { backend.requireOrBlock() } catch (e) { errOk = e.code === CONTAINER_BLOCKED_CODE && e.blocked === true && e.status?.image === 'cairnline/worker:0.3' && e.status?.required === true }
        const pass = status.blocked === true && status.required === true && errOk
        return { pass, baseline: 'blocked backend reports success or omits structured error', cairnline: `blocked=${status.blocked}; required=${status.required}; structuredThrow=${errOk}` }
      },
    },
    {
      id: 'container-backend-cache-and-throw',
      title: 'Available status is cached; a throwing probe runner becomes blocked with error code',
      async run() {
        let calls = 0; const ok = new ContainerBackend({ candidates: ['docker'], runner: () => { calls++; return { status: 0, stdout: 'Docker version 27.0.0' } } })
        const first = ok.requireOrBlock(); const second = ok.status()
        let throwCalls = 0; const broken = new ContainerBackend({ runner: () => { throwCalls++; throw Object.assign(new Error('spawn failed'), { code: 'EACCES' }) }, candidates: ['docker'] }); const s = broken.status()
        const pass = first.runtime === 'docker' && second.runtime === 'docker' && calls === 1 && s.blocked === true && s.code === CONTAINER_BLOCKED_CODE && s.checked[0].error === 'EACCES' && throwCalls === 1
        return { pass, baseline: 'probe errors escape or are not reported as structured blocked', cairnline: `runtime=${first.runtime}; calls=${calls}; throwBlocked=${s.blocked}; error=${s.checked[0].error}` }
      },
    },
  ],
}
