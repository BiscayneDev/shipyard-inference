/**
 * Producer-path rollup — the C.1 critical fix: the gateway must record the
 * enum-validated Dinghy task class (`x-dinghy-task-class` → taskHeaderHints)
 * into `metadata.requestClass` so the router's `request_completed` events land
 * on the hub with a REAL surface label. Before the fix, every row of
 * `GET /api/me/usage` bucketed to 'unknown' from real traffic.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createGatewayApp } from '../src/gateway/index.js'
import { MemoryApiKeyStore } from '../src/gateway/keys.js'
import { TelemetryHub, createInProcessReporter } from '../src/operator/index.js'
import type { TelemetryReporter } from '../src/operator/reporter.js'
import { candidate, mockProvider, model } from './helpers.js'

const DAY = 86_400_000

test('producer path: x-dinghy-task-class lands on the rollup as a real surface (not unknown)', async () => {
  const hub = new TelemetryHub()
  const reporter = createInProcessReporter(hub, 'test-gateway', { flushMs: 60_000 }) as TelemetryReporter

  // Usage-reporting provider so the completion is priced (cost flows too).
  const provider = mockProvider(() => ({
    content: 'ok',
    toolCalls: [],
    stopReason: 'end_turn' as const,
    usage: { inputTokens: 1_000, outputTokens: 500 },
  }))

  // A keyStore-issued key so the request is attributed (metadata.userId),
  // mirroring how /api/me/usage scopes the rollup per project.
  const keyStore = new MemoryApiKeyStore()
  const { key, account } = await keyStore.issue({ label: 'producer-test' }, Date.now())

  const app = createGatewayApp({
    candidates: [candidate('c', provider, [model('m')])],
    keyStore,
    telemetry: reporter,
  })

  const res = await app.request('/v1/chat/completions', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${key}`,
      'content-type': 'application/json',
      'x-dinghy-task-class': 'research',
    },
    body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'hi' }] }),
  })
  assert.equal(res.status, 200)
  await res.json() // fully consume the body — spend/completion records at end-of-stream
  await reporter.flush()

  // Unknown values are dropped upstream (enum-validated), so the metadata the
  // gateway plumbs is the validated class only. Scope per-account like the
  // endpoint does (projectId ?? userId — this account has no project).
  const rollup = hub.usageRollup(DAY, { userId: account.projectId ?? account.userId })
  const surfaces = rollup.surfaces.map((s) => s.surface)
  assert.ok(
    surfaces.includes('research'),
    `expected a 'research' surface row from the real gateway path, got ${JSON.stringify(surfaces)}`,
  )
  assert.ok(!surfaces.includes('unknown'), `no traffic may bucket to 'unknown': ${JSON.stringify(surfaces)}`)
})

test('producer path: the rollup is per-account scoped like /api/me/usage keys it', async () => {
  const hub = new TelemetryHub()
  const reporter = createInProcessReporter(hub, 'test-gateway', { flushMs: 60_000 }) as TelemetryReporter

  const provider = mockProvider(() => ({
    content: 'ok',
    toolCalls: [],
    stopReason: 'end_turn' as const,
    usage: { inputTokens: 100, outputTokens: 50 },
  }))
  const keyStore = new MemoryApiKeyStore()
  const { key, account } = await keyStore.issue({ label: 'scoped' }, Date.now())

  const app = createGatewayApp({
    candidates: [candidate('c', provider, [model('m')])],
    keyStore,
    telemetry: reporter,
  })

  const res = await app.request('/v1/chat/completions', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${key}`,
      'content-type': 'application/json',
      'x-dinghy-task-class': 'lookup',
    },
    body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'hi' }] }),
  })
  assert.equal(res.status, 200)
  await res.json()
  await reporter.flush()

  // projectId ?? userId is the attribution key the endpoint uses; this account
  // has no project, so its userId is the scope.
  const scoped = hub.usageRollup(DAY, { userId: account.projectId ?? account.userId })
  assert.deepEqual(scoped.surfaces.map((s) => s.surface), ['lookup'])
  const lookup = scoped.surfaces[0]!
  assert.equal(lookup.requests, 1)
  assert.equal(lookup.inputTokens, 100)
  assert.equal(lookup.outputTokens, 50)
  assert.ok(lookup.spentUsd > 0, 'priced spend must flow through the real path')
})

test('producer path: an INVALID task class never reaches the rollup (validated plumbing only)', async () => {
  const hub = new TelemetryHub()
  const reporter = createInProcessReporter(hub, 'test-gateway', { flushMs: 60_000 }) as TelemetryReporter

  const provider = mockProvider(() => ({
    content: 'ok',
    toolCalls: [],
    stopReason: 'end_turn' as const,
    usage: { inputTokens: 10, outputTokens: 5 },
  }))
  const keyStore = new MemoryApiKeyStore()
  const { key } = await keyStore.issue({ label: 'garbage' }, Date.now())

  const app = createGatewayApp({
    candidates: [candidate('c', provider, [model('m')])],
    keyStore,
    telemetry: reporter,
  })

  const res = await app.request('/v1/chat/completions', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${key}`,
      'content-type': 'application/json',
      'x-dinghy-task-class': '<script>alert(1)</script>',
    },
    body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'hi' }] }),
  })
  assert.equal(res.status, 200)
  await res.json()
  await reporter.flush()

  const surfaces = hub.usageRollup(DAY).surfaces.map((s) => s.surface)
  assert.ok(
    !surfaces.some((s) => s !== 'unknown'),
    `an unvalidated header value must never become a surface: ${JSON.stringify(surfaces)}`,
  )
})
