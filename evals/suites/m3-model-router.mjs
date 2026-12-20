// SPDX-License-Identifier: MIT
// M3 local/external model routing fixtures (ADR-0040).
import { ModelRouter, MODEL_UNAVAILABLE_CODE } from '../../src/mission/model-router.js'

export default {
  name: 'm3-model-router', version: '0.1.0',
  fixtures: [
    {
      id: 'model-router-local-then-fallback',
      title: 'auto prefers healthy local; local unavailable/disabled falls back to external with tried log',
      async run() {
        let healthy = true
        const r = new ModelRouter({ local: { model: 'local-small', baseUrl: 'http://127.0.0.1:11434', probe: () => healthy }, external: { model: 'deepseek', baseUrl: 'https://api.example', probe: () => true } })
        const first = r.select(); healthy = false; const second = r.select({ refresh: true })
        const disabled = new ModelRouter({ local: { enabled: false, model: 'local-small' }, external: { enabled: true, model: 'deepseek', baseUrl: 'https://api.example' } }).select()
        const pass = first.route === 'local' && first.model === 'local-small' && second.route === 'external' && second.fallbackUsed === true && second.tried.some((t) => t.route === 'local' && t.reason === 'unavailable') && disabled.route === 'external'
        return { pass, baseline: 'no local-model route selection or fallback telemetry', cairnline: `first=${first.route}; fallback=${second.route} tried=${second.tried.map((t) => t.route + ':' + t.reason).join(',')}; disabledLocal=>${disabled.route}` }
      },
    },
    {
      id: 'model-router-explicit-and-strict',
      title: 'Explicit route honors fallback; fallback none blocks with MODEL_UNAVAILABLE',
      async run() {
        const router = new ModelRouter({ local: { model: 'l', probe: () => false }, external: { model: 'e', probe: () => true }, fallback: 'external' })
        const fallback = router.select({ route: 'local' })
        const strict = new ModelRouter({ local: { model: 'l', probe: () => false }, external: { model: 'e', probe: () => true }, fallback: 'none' })
        let err = null; try { strict.select({ route: 'local' }) } catch (e) { err = e }
        const preferred = new ModelRouter({ local: { model: 'l', probe: () => true }, external: { model: 'e', probe: () => true } }).select({ route: 'external' })
        const pass = fallback.route === 'external' && err?.code === MODEL_UNAVAILABLE_CODE && err.blocked === true && err.tried[0]?.reason === 'unavailable' && preferred.route === 'external'
        return { pass, baseline: 'strict local request silently falls back or throws unstructured error', cairnline: `explicit=${fallback.route}; strictCode=${err?.code}; externalPreferred=${preferred.route}` }
      },
    },
    {
      id: 'model-router-unavailable-status-cache',
      title: 'No usable route throws structured MODEL_UNAVAILABLE; status is cached',
      async run() {
        const router = new ModelRouter({ local: { model: 'l', probe: () => false }, external: { enabled: false, model: 'e' } })
        let err = null; try { router.select() } catch (e) { err = e }
        const cached = router.status(); const healthy = new ModelRouter({ external: { model: 'e', probe: () => true } })
        const pass = err?.code === MODEL_UNAVAILABLE_CODE && err.blocked === true && err.tried.length === 2 && router.status() === cached && healthy.select().route === 'external' && healthy.status().local.configured === false
        return { pass, baseline: 'no routes reports success or probes repeatedly', cairnline: `code=${err?.code}; tried=${err?.tried?.length}; cacheStable=${router.status() === cached}; externalOnly=${healthy.select().route}` }
      },
    },
  ],
}
