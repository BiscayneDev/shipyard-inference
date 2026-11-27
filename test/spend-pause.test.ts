/**
 * Task A.4 — operator pause-all spending kill switch.
 *
 * A paused gateway refuses every BILLABLE request with a 503 body carrying
 * `cap: 'paused'`; zero-cost traffic STILL passes (a $0 bill is never
 * blocked). The pause is checked BEFORE spend checks (a paused gateway
 * refuses regardless of ceilings) and AFTER auth (unauthenticated callers
 * get 401, not the pause body). Refusals are rejected_pre_flight outcomes:
 * zero upstream attempts, cost 0.
 *
 * The flag lives on a small shared operator/gateway state module — the token-
 * gated operator api router toggles it, the inference gateway reads it
 * (single deployment state, mirroring how both apps mount in one process).
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setSpendPaused, spendPauseState } from '../src/gateway/spend-pause.js'
import { MemorySpendTracker } from '../src/gateway/spend.js'
import { createOperatorConsole, TelemetryHub } from '../src/operator/index.js'
import { candidate, model, staticProvider } from './helpers.js'
import { createGatewayApp } from '../src/gateway/index.js'

test.afterEach(() => {
  spendPauseState.paused = false
})

const chatReq = (key: string, body: Record<string, unknown>) =>
  ({
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'm', messages: [{ role: 'user', content: 'hi' }], ...body }),
  }) as const

// --- Operator api router: the toggle ---

test('the operator api router exposes the pause toggle behind the operator token', async () => {
  const app = createOperatorConsole({ hub: new TelemetryHub(), operatorTokens: ['op-secret'], ingestTokens: ['ingest'] })
  // Unauthenticated callers get 401, never the pause state.
  const anon = await app.request('/api/spend/pause', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"paused":true}' })
  assert.equal(anon.status, 401)
  const anonGet = await app.request('/api/spend/pause')
  assert.equal(anonGet.status, 401)
  // Toggle on.
  const on = await app.request('/api/spend/pause', {
    method: 'POST',
    headers: { authorization: 'Bearer op-secret', 'content-type': 'application/json' },
    body: JSON.stringify({ paused: true }),
  })
  assert.equal(on.status, 200)
  assert.deepEqual(await on.json(), { paused: true })
  // State is readable back.
  const read = await app.request('/api/spend/pause', { headers: { authorization: 'Bearer op-secret' } })
  assert.equal(read.status, 200)
  assert.deepEqual(await read.json(), { paused: true })
  // Toggle off.
  const off = await app.request('/api/spend/pause', {
    method: 'POST',
    headers: { authorization: 'Bearer op-secret', 'content-type': 'application/json' },
    body: JSON.stringify({ paused: false }),
  })
  assert.deepEqual(await off.json(), { paused: false })
})

test('the pause toggle rejects a non-boolean body', async () => {
  const app = createOperatorConsole({ hub: new TelemetryHub(), operatorTokens: ['op-secret'], ingestTokens: ['ingest'] })
  const res = await app.request('/api/spend/pause', {
    method: 'POST',
    headers: { authorization: 'Bearer op-secret', 'content-type': 'application/json' },
    body: JSON.stringify({ paused: 'yes' }),
  })
  assert.equal(res.status, 400)
})

// --- Gateway: paused refusals ---

test('a paused gateway refuses every BILLABLE request with a 503 cap:"paused" body', async () => {
  setSpendPaused(true)
  const app = createGatewayApp({
    candidates: [candidate('c', staticProvider('hello'), [model('m')])],
    apiKeys: ['sk-paused'],
  })
  const res = await app.request('/v1/chat/completions', chatReq('sk-paused', {}))
  assert.equal(res.status, 503)
  const body = (await res.json()) as { error: { cap?: string; type?: string } }
  assert.equal(body.error.cap, 'paused')
  assert.equal(body.error.type, 'spending_paused')
})

test('zero-cost traffic STILL PASSES when paused (a $0 bill is never blocked)', async () => {
  setSpendPaused(true)
  const app = createGatewayApp({
    candidates: [
      candidate('c', staticProvider('free'), [model('m', { inputCostPerMTok: 0, outputCostPerMTok: 0 })]),
    ],
    apiKeys: ['sk-free'],
  })
  const res = await app.request('/v1/chat/completions', chatReq('sk-free', {}))
  assert.equal(res.status, 200, 'zero-priced traffic passes the pause')
})

test('unauthenticated callers get 401, not the pause body, while paused', async () => {
  setSpendPaused(true)
  const app = createGatewayApp({
    candidates: [candidate('c', staticProvider('hello'), [model('m')])],
    apiKeys: ['sk-real'],
  })
  const res = await app.request('/v1/chat/completions', {
    method: 'POST',
    headers: { authorization: 'Bearer sk-wrong', 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'm', messages: [{ role: 'user', content: 'hi' }] }),
  })
  assert.equal(res.status, 401)
  const body = (await res.json()) as { error?: { cap?: string } }
  assert.notEqual(body.error?.cap, 'paused')
})

test('the pause is checked BEFORE spend checks: an at-ceiling key gets the pause body, not a 402', async () => {
  setSpendPaused(true)
  const tracker = new MemorySpendTracker({ defaultCeilingUsd: 5 })
  tracker.record('sk-over', 5) // cumulative breaker would 402 this key
  const app = createGatewayApp({
    candidates: [candidate('c', staticProvider('hello'), [model('m')])],
    apiKeys: ['sk-over'],
    spend: { tracker, ratePerMinute: { ceilingUsd: 0.001 } },
  })
  const res = await app.request('/v1/chat/completions', chatReq('sk-over', {}))
  assert.equal(res.status, 503, 'pause wins over every spend ceiling')
  const body = (await res.json()) as { error: { cap?: string } }
  assert.equal(body.error.cap, 'paused')
})

test('unpausing restores normal routing', async () => {
  const app = createGatewayApp({
    candidates: [candidate('c', staticProvider('hello'), [model('m')])],
    apiKeys: ['sk-resume'],
  })
  setSpendPaused(true)
  const paused = await app.request('/v1/chat/completions', chatReq('sk-resume', {}))
  assert.equal(paused.status, 503)
  setSpendPaused(false)
  const resumed = await app.request('/v1/chat/completions', chatReq('sk-resume', {}))
  assert.equal(resumed.status, 200)
})

// --- FIX (A.4 spec-gap review): the pause FAILS CLOSED on unestimateable traffic ---
//
// The rate cap keeps its spec'd fail-OPEN on null (a throttle is only a
// guardrail; a false block is worse). The pause is the OPPOSITE: it is the
// operator's kill switch, and a false allow defeats its purpose — `auto`
// requests route to priced models and record real spend, exactly the traffic
// the switch exists to stop. So while paused, ONLY an estimate of exactly $0
// (priced-free, e.g. an Ollama-only ladder) passes; null (auto / unknown /
// unpriced) BLOCKS with the paused body.

test('the pause fails CLOSED: a paused gateway refuses model:"auto" that would route to a PRICED candidate', async () => {
  setSpendPaused(true)
  const app = createGatewayApp({
    candidates: [candidate('c', staticProvider('hello'), [model('m')])],
    apiKeys: ['sk-auto'],
  })
  const res = await app.request('/v1/chat/completions', chatReq('sk-auto', { model: 'auto' }))
  assert.equal(res.status, 503, 'unestimateable-but-billable traffic is blocked while paused')
  const body = (await res.json()) as { error?: { cap?: string } }
  assert.equal(body.error?.cap, 'paused')
})

test('the pause fails CLOSED on unknown/unpriced models too (null estimate blocks while paused)', async () => {
  setSpendPaused(true)
  const app = createGatewayApp({
    candidates: [candidate('c', staticProvider('hello'), [model('m')])],
    apiKeys: ['sk-unknown'],
  })
  const res = await app.request('/v1/chat/completions', chatReq('sk-unknown', { model: 'never-heard-of' }))
  assert.equal(res.status, 503)
  const body = (await res.json()) as { error?: { cap?: string } }
  assert.equal(body.error?.cap, 'paused')
})

test('the pause still passes a genuinely zero-cost path while paused (priced at $0)', async () => {
  setSpendPaused(true)
  const app = createGatewayApp({
    // An Ollama-style local ladder: explicitly priced at $0, named (not auto)
    // so the estimate resolves to exactly 0 rather than null.
    candidates: [
      candidate('ollama', staticProvider('local'), [model('llama-local', { inputCostPerMTok: 0, outputCostPerMTok: 0 })]),
    ],
    apiKeys: ['sk-local'],
  })
  const res = await app.request('/v1/chat/completions', chatReq('sk-local', { model: 'llama-local' }))
  assert.equal(res.status, 200, 'the only $0-priced path the pause defends is a RESOLVED $0 estimate')
})

test('unpausing restores auto routing that the fail-closed pause had blocked', async () => {
  const app = createGatewayApp({
    candidates: [candidate('c', staticProvider('hello'), [model('m')])],
    apiKeys: ['sk-resume-auto'],
  })
  setSpendPaused(true)
  const paused = await app.request('/v1/chat/completions', chatReq('sk-resume-auto', { model: 'auto' }))
  assert.equal(paused.status, 503)
  setSpendPaused(false)
  const resumed = await app.request('/v1/chat/completions', chatReq('sk-resume-auto', { model: 'auto' }))
  assert.equal(resumed.status, 200)
})
