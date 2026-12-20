// SPDX-License-Identifier: MIT
// M3 model router (local/external) tests (ADR-0040).
import test from 'node:test'
import assert from 'node:assert/strict'
import { ModelRouter, MODEL_UNAVAILABLE_CODE } from '../src/mission/model-router.js'

test('auto route prefers healthy local, falls back to external when local is unavailable or disabled', () => {
  let localHealthy = true
  const router = new ModelRouter({ local: { model: 'local-small', baseUrl: 'http://127.0.0.1:11434', probe: () => localHealthy }, external: { model: 'deepseek', baseUrl: 'https://api.example', probe: () => true } })
  assert.deepEqual({ route: router.select().route, model: router.select().model }, { route: 'local', model: 'local-small' })
  localHealthy = false
  const r = router.select({ refresh: true })
  assert.equal(r.route, 'external'); assert.equal(r.fallbackUsed, true); assert.ok(r.tried.some((t) => t.route === 'local' && t.reason === 'unavailable'))
  const disabled = new ModelRouter({ local: { enabled: false, model: 'local-small' }, external: { enabled: true, model: 'deepseek', baseUrl: 'https://api.example' } })
  assert.equal(disabled.select().route, 'external')
})

test('explicit route honors fallback; fallback none blocks unavailable primary with MODEL_UNAVAILABLE', () => {
  const router = new ModelRouter({ local: { model: 'l', probe: () => false }, external: { model: 'e', probe: () => true }, fallback: 'external' })
  assert.equal(router.select({ route: 'local' }).route, 'external')
  const strict = new ModelRouter({ local: { model: 'l', probe: () => false }, external: { model: 'e', probe: () => true }, fallback: 'none' })
  assert.throws(() => strict.select({ route: 'local' }), (e) => e.code === MODEL_UNAVAILABLE_CODE && e.blocked === true && e.tried[0].reason === 'unavailable')
  const externalPreferred = new ModelRouter({ local: { model: 'l', probe: () => true }, external: { model: 'e', probe: () => true } })
  assert.equal(externalPreferred.select({ route: 'external' }).route, 'external')
})

test('no configured or available routes throws structured MODEL_UNAVAILABLE; status caches until refresh', () => {
  const router = new ModelRouter({ local: { model: 'l', probe: () => false }, external: { enabled: false, model: 'e' } })
  assert.throws(() => router.select(), (e) => e.code === MODEL_UNAVAILABLE_CODE && e.blocked === true && e.tried.length === 2 && e.status?.local?.available === false)
  assert.equal(router.status().local.available, false)
  const cached = router.status(); assert.equal(router.status(), cached)
  const healthy = new ModelRouter({ external: { model: 'e', probe: () => true } }); assert.equal(healthy.select().route, 'external'); assert.equal(healthy.status().local.configured, false)
})
