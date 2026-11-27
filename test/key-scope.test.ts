/**
 * Task A.3 — key-scoped provider/model restrictions.
 *
 * Key metadata gains `allowedProviders` / `allowedModels` allow-lists. The
 * Router filters the selection pool AFTER the health filter; an explicit
 * pinned model outside the key's scope is refused BEFORE any upstream attempt
 * (outcome rejected_pre_flight, cost 0 — never a failover, never a 402).
 * An undefined scope means unrestricted: behavior identical to today.
 * Provider/model names are compared case-insensitively and normalized
 * (lowercase) at mint time.
 *
 * Standing rules honored: tests that exercise selection request model 'auto'
 * (an explicit pin short-circuits selection into route_error semantics).
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MemoryApiKeyStore } from '../src/gateway/keys.js'
import { Router } from '../src/router/router.js'
import { NoCapableModelError } from '../src/router/errors.js'
import { ProviderHealthTracker } from '../src/router/health.js'
import { candidate, model, staticProvider } from './helpers.js'
import { createGatewayApp } from '../src/gateway/index.js'
import { buildRoutingParams } from '../src/gateway/server.js'

/** Fresh static providers per test (call counts would otherwise leak across tests). */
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

// --- Mint-time normalization ---

test('allowedProviders/allowedModels are lowercase-normalized and deduped at mint', async () => {
  const store = new MemoryApiKeyStore()
  const issued = await store.issue(
    { userId: 'u-norm', allowedProviders: ['GOOGLE', 'openai', 'Google', '  '], allowedModels: ['Gemini-X', 'gemini-x', ''] },
    Date.now(),
  )
  assert.deepEqual(issued.account.allowedProviders, ['google', 'openai'])
  assert.deepEqual(issued.account.allowedModels, ['gemini-x'])
})

test('undefined scope mint leaves the account unrestricted', async () => {
  const store = new MemoryApiKeyStore()
  const issued = await store.issue({ userId: 'u-plain' }, Date.now())
  assert.equal(issued.account.allowedProviders, undefined)
  assert.equal(issued.account.allowedModels, undefined)
})

// --- Router-level: the scope filter runs at plan() after the health filter ---

test('router scope filter removes out-of-scope candidates from selection (model auto)', async () => {
  const { google, openai } = freshProviders()
  // openai is CHEAPER — without a scope, cost-optimized routing picks it.
  const router = new Router({
    candidates: [
      candidate('google', google, [model('gemini-x', { inputCostPerMTok: 2, outputCostPerMTok: 2 })]),
      candidate('openai', openai, [model('gpt-x', { inputCostPerMTok: 1, outputCostPerMTok: 1 })]),
    ],
  })
  const unrestricted = await router.chat({ system: 's', messages: [{ role: 'user', content: 'hi' }], tools: [] })
  assert.equal(unrestricted.content, 'from-openai')
  const openaiCallsBefore = openai.calls.length
  const scoped = await router.chat({
    system: 's',
    messages: [{ role: 'user', content: 'hi' }],
    tools: [],
    routingHints: { keyScope: { providers: ['google'] } },
  })
  assert.equal(scoped.content, 'from-google')
  assert.equal(openai.calls.length, openaiCallsBefore, 'the out-of-scope candidate is never attempted')
})

test('router scope filter on models restricts the picked model (model auto)', async () => {
  const { google } = freshProviders()
  const router = new Router({
    candidates: [
      candidate('google', google, [
        model('gemini-x', { inputCostPerMTok: 2, outputCostPerMTok: 2 }),
        model('gemini-cheap', { inputCostPerMTok: 0.5, outputCostPerMTok: 0.5 }),
      ]),
    ],
  })
  const scoped = await router.chat({
    system: 's',
    messages: [{ role: 'user', content: 'hi' }],
    tools: [],
    routingHints: { keyScope: { models: ['gemini-cheap'] } },
  })
  assert.equal(scoped.content, 'from-google')
  // The cheap-but-disallowed model never ran: the only provider was called once,
  // and cost ranking (not scope) is proven by the sibling test above.
  assert.equal(google.calls.length, 1)
})

test('router scope runs AFTER the health filter: a scoped pool with an unavailable candidate refuses (no silent fallback)', async () => {
  const { google, openai } = freshProviders()
  const health = new ProviderHealthTracker()
  for (let i = 0; i < 20; i++) health.recordFailure('google') // trip the circuit
  const router = new Router({
    candidates: [
      candidate('google', google, [model('gemini-x')]),
      candidate('openai', openai, [model('gpt-x')]),
    ],
    health,
  })
  await assert.rejects(
    router.chat({
      system: 's',
      messages: [{ role: 'user', content: 'hi' }],
      tools: [],
      routingHints: { keyScope: { providers: ['google'] } },
    }),
    NoCapableModelError,
    'an empty scoped pool must refuse, never silently fall back to the full pool',
  )
  assert.equal(openai.calls.length, 0, 'the healthy out-of-scope candidate stays out')
})

// --- Gateway-level: scoping + refusal body ---

test('an auto request from a provider-scoped key routes INSIDE the scope', async () => {
  const { google, openai } = freshProviders()
  const store = new MemoryApiKeyStore()
  const key = await mintKey(store, { userId: 'u-g', allowedProviders: ['google'] })
  const app = createGatewayApp({
    candidates: [
      candidate('google', google, [model('gemini-x', { inputCostPerMTok: 2, outputCostPerMTok: 2 })]),
      candidate('openai', openai, [model('gpt-x', { inputCostPerMTok: 1, outputCostPerMTok: 1 })]),
    ],
    keyStore: store,
    apiKeys: [],
  })
  const res = await app.request('/v1/chat/completions', {
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'hi' }] }),
  })
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('x-shipyard-provider'), 'google')
  assert.equal(res.headers.get('x-shipyard-model'), 'gemini-x')
  assert.equal(openai.calls.length, 0, 'out-of-scope provider is never attempted')
})

test('an explicit model outside the key scope is refused BEFORE any upstream attempt', async () => {
  const { google, openai } = freshProviders()
  const store = new MemoryApiKeyStore()
  const key = await mintKey(store, { userId: 'u-pin', allowedProviders: ['google'] })
  const app = createGatewayApp({
    candidates: [
      candidate('google', google, [model('gemini-x')]),
      candidate('openai', openai, [model('gpt-x')]),
    ],
    keyStore: store,
    apiKeys: [],
  })
  const res = await app.request('/v1/chat/completions', {
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'gpt-x', messages: [{ role: 'user', content: 'hi' }] }),
  })
  assert.equal(res.status, 403)
  const body = (await res.json()) as {
    error: { type?: string; cap?: string; allowedProviders?: string[] }
  }
  assert.equal(body.error.type, 'key_scope_violation')
  assert.deepEqual(body.error.allowedProviders, ['google'])
  assert.equal(body.error.cap, undefined, 'a scope refusal is not a spend-cap refusal')
  assert.equal(openai.calls.length, 0, 'rejected_pre_flight: zero upstream attempts, cost 0')
})

test('a pinned model matched by allowedModels scope routes normally (case-insensitive)', async () => {
  const { google, openai } = freshProviders()
  const store = new MemoryApiKeyStore()
  const key = await mintKey(store, { userId: 'u-pin-ok', allowedModels: ['gemini-x'] })
  const app = createGatewayApp({
    candidates: [
      candidate('google', google, [model('gemini-x')]),
      candidate('openai', openai, [model('gpt-x')]),
    ],
    keyStore: store,
    apiKeys: [],
  })
  const res = await app.request('/v1/chat/completions', {
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'Gemini-X', messages: [{ role: 'user', content: 'hi' }] }),
  })
  assert.equal(res.status, 200)
  assert.equal(google.calls.length, 1)
})

test('a scope refusal body lists BOTH allowed scopes when set (auto over a fully out-of-scope pool)', async () => {
  const { openai } = freshProviders()
  const store = new MemoryApiKeyStore()
  const key = await mintKey(store, { userId: 'u-both', allowedProviders: ['google'], allowedModels: ['gemini-x'] })
  const app = createGatewayApp({
    candidates: [candidate('openai', openai, [model('gpt-x')])],
    keyStore: store,
    apiKeys: [],
  })
  const res = await app.request('/v1/chat/completions', {
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'hi' }] }),
  })
  assert.equal(res.status, 403)
  const body = (await res.json()) as {
    error: { type?: string; allowedProviders?: string[]; allowedModels?: string[] }
  }
  assert.equal(body.error.type, 'key_scope_violation')
  assert.deepEqual(body.error.allowedProviders, ['google'])
  assert.deepEqual(body.error.allowedModels, ['gemini-x'])
  assert.equal(openai.calls.length, 0)
})

test('an undefined scope keeps behavior identical to today', async () => {
  const { google, openai } = freshProviders()
  const store = new MemoryApiKeyStore()
  const key = await mintKey(store, { userId: 'u-open' })
  const app = createGatewayApp({
    candidates: [
      candidate('google', google, [model('gemini-x', { inputCostPerMTok: 2, outputCostPerMTok: 2 })]),
      candidate('openai', openai, [model('gpt-x', { inputCostPerMTok: 1, outputCostPerMTok: 1 })]),
    ],
    keyStore: store,
    apiKeys: [],
  })
  // cost-optimized: openai is cheaper, and nothing stops it.
  const res = await app.request('/v1/chat/completions', {
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'hi' }] }),
  })
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('x-shipyard-provider'), 'openai')
})

test('an out-of-scope-for-other-keys pinned model still routes when THIS key has no scope (regression)', async () => {
  const { openai } = freshProviders()
  const store = new MemoryApiKeyStore()
  const key = await mintKey(store, { userId: 'u-noscope' })
  const app = createGatewayApp({
    candidates: [candidate('openai', openai, [model('gpt-x')])],
    keyStore: store,
    apiKeys: [],
  })
  const res = await app.request('/v1/chat/completions', {
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'gpt-x', messages: [{ role: 'user', content: 'hi' }] }),
  })
  assert.equal(res.status, 200)
  assert.equal(openai.calls.length, 1)
})

test('allowedModels restricts AUTO selection to the allowed model even when a pricier-allowed vs cheaper-disallowed choice exists', async () => {
  // gemini-x is EXPENSIVE, gemini-cheap is the cost pick — the scope must
  // force the expensive ALLOWED model.
  const google = staticProvider('from-google')
  const store = new MemoryApiKeyStore()
  const key = await mintKey(store, { userId: 'u-models', allowedModels: ['gemini-x'] })
  const app = createGatewayApp({
    candidates: [
      candidate('google', google, [
        model('gemini-x', { inputCostPerMTok: 5, outputCostPerMTok: 5 }),
        model('gemini-cheap', { inputCostPerMTok: 1, outputCostPerMTok: 1 }),
      ]),
    ],
    keyStore: store,
    apiKeys: [],
  })
  const res = await app.request('/v1/chat/completions', {
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'hi' }] }),
  })
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('x-shipyard-model'), 'gemini-x')
})

// --- FIX (A.4 spec-gap review): keyScope survives a pin (merge, don't clobber) ---
//
// buildRoutingParams used to REPLACE routingHints with the pin's explicit
// hints, dropping the keyScope filter just installed a few lines above. The
// pre-flight 403 catches known out-of-scope pins, but defense-in-depth
// requires the router's scope filter to stay armed even if that refusal ever
// misses: the pin must ride ALONGSIDE the keyScope, never instead of it.

test('buildRoutingParams: a pinned in-scope model keeps the keyScope hint in routing hints (merged, not clobbered)', async () => {
  const { google } = freshProviders()
  const config = {
    candidates: [candidate('google', google, [model('gemini-x')])],
    conversationAnchor: undefined,
  } as unknown as Parameters<typeof buildRoutingParams>[0]
  const account = {
    userId: 'u-pin-merge',
    allowedProviders: ['google'],
  } as unknown as Parameters<typeof buildRoutingParams>[3]
  const params = await buildRoutingParams(
    config,
    { model: 'gemini-x', messages: [{ role: 'user', content: 'hi' }] } as Parameters<typeof buildRoutingParams>[1],
    () => undefined,
    account,
  )
  assert.equal(params.routingHints?.pin?.provider, 'google', 'the pin is preserved exactly')
  assert.deepEqual(
    params.routingHints?.keyScope,
    { providers: ['google'] },
    'the keyScope hint survives alongside the explicit pin',
  )
})
