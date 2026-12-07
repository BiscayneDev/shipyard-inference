/**
 * FIX (A.4 spec-gap review) — the Anthropic surface (`/v1/messages`) is a FULL
 * billable path (authOrPayment → router.chat → recordProjectSpend) but ran
 * WITHOUT the operator pause gate, the keyScope pre-flight, the keyScope
 * routing hints, or the per-minute rate cap. Both chat surfaces must consume
 * the SAME gate implementations (src/gateway/billable-gates.ts), in the same
 * order as `/v1/chat/completions`:
 *
 *   pause (after auth, before spend checks) → project cap → rate cap →
 *   keyScope pinned refusal → keyScope hints into routing params
 *
 * Refusals on this surface carry the Anthropic error envelope
 * (`{ type: 'error', error: {...} }`) around the SAME inner bodies the OpenAI
 * surface returns.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setSpendPaused, spendPauseState } from '../src/gateway/spend-pause.js'
import { MemorySpendTracker } from '../src/gateway/spend.js'
import { MemoryApiKeyStore } from '../src/gateway/keys.js'
import { candidate, model, staticProvider } from './helpers.js'
import { createGatewayApp } from '../src/gateway/index.js'

test.afterEach(() => {
  spendPauseState.paused = false
})

function freshProviders() {
  return {
    google: staticProvider('from-google'),
    openai: staticProvider('from-openai'),
  }
}

async function mintKey(
  store: MemoryApiKeyStore,
  input: Parameters<MemoryApiKeyStore['issue']>[0],
): Promise<string> {
  const issued = await store.issue(input, Date.now())
  return issued.key
}

const anthropicReq = (
  headers: Record<string, string>,
  body: Record<string, unknown>,
) =>
  ({
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ max_tokens: 64, messages: [{ role: 'user', content: 'hi' }], ...body }),
  }) as const

// --- FIX 1: the pause gate fires on /v1/messages ---

test('a paused gateway refuses a BILLABLE /v1/messages request with a 503 cap:"paused" body (Anthropic envelope)', async () => {
  setSpendPaused(true)
  const app = createGatewayApp({
    candidates: [candidate('c', staticProvider('hello'), [model('m')])],
    apiKeys: ['sk-paused'],
  })
  const res = await app.request(
    '/v1/messages',
    anthropicReq({ authorization: 'Bearer sk-paused' }, { model: 'm' }),
  )
  assert.equal(res.status, 503)
  const body = (await res.json()) as { type: string; error: { cap?: string; type?: string } }
  assert.equal(body.type, 'error')
  assert.equal(body.error.cap, 'paused')
  assert.equal(body.error.type, 'spending_paused')
})

test('a paused gateway still serves a genuinely $0-priced /v1/messages request', async () => {
  setSpendPaused(true)
  const app = createGatewayApp({
    candidates: [
      candidate('c', staticProvider('free'), [model('m', { inputCostPerMTok: 0, outputCostPerMTok: 0 })]),
    ],
    apiKeys: ['sk-free'],
  })
  const res = await app.request(
    '/v1/messages',
    anthropicReq({ authorization: 'Bearer sk-free' }, { model: 'm' }),
  )
  assert.equal(res.status, 200, 'a $0 bill is never refused — zero-priced traffic passes the pause')
})

// --- FIX 2: pause FAILS CLOSED on unestimateable traffic ---

test('a paused gateway refuses /v1/messages `model:"auto"` when a PRICED candidate would serve it (kill switch fails closed)', async () => {
  setSpendPaused(true)
  const { google } = freshProviders()
  const app = createGatewayApp({
    candidates: [candidate('google', google, [model('gemini-x', { inputCostPerMTok: 1, outputCostPerMTok: 1 })])],
    apiKeys: ['sk-auto'],
  })
  const res = await app.request(
    '/v1/messages',
    anthropicReq({ authorization: 'Bearer sk-auto' }, { model: 'auto' }),
  )
  assert.equal(res.status, 503, 'auto is served at real cost — the pause must block it, never fail open')
  const body = (await res.json()) as { error: { cap?: string } }
  assert.equal(body.error.cap, 'paused')
  assert.equal(google.calls.length, 0, 'zero upstream attempts while paused')
})

// --- FIX 1: keyScope pre-flight + hints on /v1/messages ---

test('a scoped key pinning an OUT-OF-SCOPE model on /v1/messages gets the 403 key_scope_violation with zero upstream attempts', async () => {
  const { google, openai } = freshProviders()
  const store = new MemoryApiKeyStore()
  const key = await mintKey(store, { userId: 'u-msg-scope', allowedProviders: ['google'] })
  const app = createGatewayApp({
    candidates: [
      candidate('google', google, [model('gemini-x')]),
      candidate('openai', openai, [model('gpt-x')]),
    ],
    keyStore: store,
    apiKeys: [],
  })
  const res = await app.request(
    '/v1/messages',
    anthropicReq({ authorization: `Bearer ${key}` }, { model: 'gpt-x' }),
  )
  assert.equal(res.status, 403)
  const body = (await res.json()) as {
    type: string
    error: { type?: string; cap?: string; allowedProviders?: string[] }
  }
  assert.equal(body.type, 'error')
  assert.equal(body.error.type, 'key_scope_violation')
  assert.deepEqual(body.error.allowedProviders, ['google'])
  assert.equal(body.error.cap, undefined, 'a scope refusal is not a spend-cap refusal')
  assert.equal(openai.calls.length, 0, 'rejected_pre_flight: zero upstream attempts, cost 0')
})

test('a scoped key pinning an IN-SCOPE model on /v1/messages routes normally', async () => {
  const { google, openai } = freshProviders()
  const store = new MemoryApiKeyStore()
  const key = await mintKey(store, { userId: 'u-msg-scope-ok', allowedProviders: ['google'] })
  const app = createGatewayApp({
    candidates: [
      candidate('google', google, [model('gemini-x')]),
      candidate('openai', openai, [model('gpt-x')]),
    ],
    keyStore: store,
    apiKeys: [],
  })
  const res = await app.request(
    '/v1/messages',
    anthropicReq({ authorization: `Bearer ${key}` }, { model: 'gemini-x' }),
  )
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('x-shipyard-provider'), 'google')
  assert.equal(openai.calls.length, 0)
})

// --- FIX 1: the per-minute rate cap fires on /v1/messages ---

test('a priced /v1/messages request is blocked with cap:"rate" when trailing-60s spend + estimate crosses the ceiling', async () => {
  const tracker = new MemorySpendTracker({ defaultCeilingUsd: 100 })
  const app = createGatewayApp({
    candidates: [candidate('c', staticProvider('hello'), [model('m')])],
    apiKeys: ['sk-rate'],
    spend: { tracker, ratePerMinute: { ceilingUsd: 0.001 } },
  })
  const res = await app.request(
    '/v1/messages',
    // max_tokens drives the output half of the estimate; 64 tokens at $1/MTok
    // ($0.00006) would sit UNDER the 0.001 ceiling — ask big enough to cross.
    anthropicReq({ authorization: 'Bearer sk-rate' }, { model: 'm', max_tokens: 100_000 }),
  )
  assert.equal(res.status, 402)
  const body = (await res.json()) as { type: string; error: { cap?: string; limit?: number; spent?: number } }
  assert.equal(body.error.cap, 'rate')
  assert.equal(body.error.limit, 0.001)
  assert.ok(typeof body.error.spent === 'number', '402 body carries the trailing-60s spend')
})
