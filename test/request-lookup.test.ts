import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createGatewayApp } from '../src/gateway/index.js'
import type { LLMStreamEvent } from '../src/types.js'
import {
  candidate,
  model,
  streamingProvider,
} from './helpers.js'
import {
  REQUEST_RING_MAX,
  REQUEST_TTL_MS,
  setRequestLookupOperatorTokens,
} from '../src/gateway/requests.js'

const AUTH_A = { authorization: 'Bearer sk-a', 'content-type': 'application/json' }
const AUTH_B = { authorization: 'Bearer sk-b', 'content-type': 'application/json' }
const AUTH_OP = { authorization: 'Bearer op-token', 'content-type': 'application/json' }

/** The distinctive prompt content submitted in tests — must NEVER come back. */
const NEEDLE = 'ZDR-NEEDLE super-secret prompt ::1682f30e::do-not-store'

function appFor(keys: string[], requestLookup?: { maxRecords?: number; ttlMs?: number }) {
  return createGatewayApp({
    candidates: [
      candidate(
        'c1',
        streamingProvider([
          { type: 'text_delta', text: 'hello there' } as LLMStreamEvent,
          {
            type: 'done',
            response: {
              content: 'hello there',
              toolCalls: [],
              stopReason: 'end_turn',
              usage: { inputTokens: 12, outputTokens: 34 },
            },
          } as LLMStreamEvent,
        ]),
        [model('m1', { inputCostPerMTok: 2, outputCostPerMTok: 3 })],
      ),
    ],
    apiKeys: keys,
    requestLookup,
  })
}

function chatBody(stream: boolean): string {
  return JSON.stringify({
    model: 'm1',
    messages: [{ role: 'user', content: NEEDLE }],
    stream,
  })
}

/** Parse an SSE body into parsed JSON chunks. */
function parseSSE(body: string): Array<Record<string, unknown>> {
  return body
    .split('\n')
    .filter((l) => l.startsWith('data: '))
    .map((l) => l.slice(6).trim())
    .filter((d) => d !== '[DONE]')
    .map((d) => JSON.parse(d) as Record<string, unknown>)
}

/** Stream one chat and return the x_shipyard receipt + the chunk id. */
async function streamOne(app: ReturnType<typeof createGatewayApp>) {
  const res = await app.request('/v1/chat/completions', {
    method: 'POST',
    headers: AUTH_A,
    body: chatBody(true),
  })
  assert.equal(res.status, 200)
  const chunks = parseSSE(await res.text())
  const trailer = chunks.find((c) => c.x_shipyard !== undefined)
  assert.ok(trailer, 'expected an x_shipyard trailer chunk')
  return { receipt: trailer!.x_shipyard as Record<string, unknown>, id: String(trailer!.id) }
}

test('request ids are crypto-random and unguessable (24 hex chars, no collisions)', async () => {
  const app = appFor(['sk-a'])
  const first = await streamOne(app)
  const second = await streamOne(app)
  assert.match(first.id, /^chatcmpl-[0-9a-f]{24}$/)
  assert.match(second.id, /^chatcmpl-[0-9a-f]{24}$/)
  assert.notEqual(first.id, second.id)
})

test('GET /v1/requests/:id returns the stripped-down record for the owning key', async () => {
  const app = appFor(['sk-a'])
  const { id, receipt } = await streamOne(app)

  const res = await app.request(`/v1/requests/${id}`, { headers: AUTH_A })
  assert.equal(res.status, 200)
  const record = (await res.json()) as Record<string, unknown>

  // Receipt fields are joinable to the stored lookup record.
  assert.equal(record.id, id)
  assert.equal(record.model, 'm1')
  assert.equal(record.provider, receipt.provider)
  assert.equal(record.costUsd, receipt.costUsd)
  assert.equal(record.billed, receipt.billed)
  assert.equal(record.outcome, receipt.outcome)
  assert.ok(record.tokens && typeof record.tokens === 'object')
  assert.deepEqual(record.tokens, { inputTokens: 12, outputTokens: 34 })
  assert.equal(typeof record.createdAt, 'number')
})

test('ZDR needle: the submitted prompt never appears in the lookup response', async () => {
  const app = appFor(['sk-a'])
  const { id } = await streamOne(app)

  const res = await app.request(`/v1/requests/${id}`, { headers: AUTH_A })
  assert.equal(res.status, 200)
  const text = await res.text()
  assert.ok(!text.includes(NEEDLE), 'lookup response leaked the prompt content')
  assert.ok(!text.includes('super-secret'), 'lookup response leaked prompt fragments')

  // The response carries ONLY the retention allow-list — no prompt/body/content keys.
  const record = JSON.parse(text) as Record<string, unknown>
  const allowed = new Set([
    'id', 'model', 'provider', 'tier', 'tokens', 'costUsd', 'priceVersion',
    'billed', 'outcome', 'createdAt', 'ttftMs', 'durationMs',
  ])
  for (const key of Object.keys(record)) {
    assert.ok(allowed.has(key), `unexpected key in record response: ${key}`)
  }
})

test('a different key cannot see another key’s request (404, no evidence)', async () => {
  const app = appFor(['sk-a', 'sk-b'])
  const { id } = await streamOne(app)

  const res = await app.request(`/v1/requests/${id}`, { headers: AUTH_B })
  assert.equal(res.status, 404)
  const body = (await res.json()) as { error?: { message?: string } }
  assert.ok(!JSON.stringify(body).includes('sk-a'), 'error body leaked the owner key')
})

test('an operator token may look up any request; unauthenticated callers get 401', async () => {
  setRequestLookupOperatorTokens(['op-token'])
  try {
    const app = appFor(['sk-a'])
    const { id } = await streamOne(app)

    const op = await app.request(`/v1/requests/${id}`, { headers: AUTH_OP })
    assert.equal(op.status, 200)
    const record = (await op.json()) as Record<string, unknown>
    assert.equal(record.id, id)

    const unauth = await app.request(`/v1/requests/${id}`)
    assert.equal(unauth.status, 401)
  } finally {
    setRequestLookupOperatorTokens([])
  }
})

test('an unknown request id is a 404, never a 500', async () => {
  const app = appFor(['sk-a'])
  const res = await app.request('/v1/requests/chatcmpl-000000000000000000000000', { headers: AUTH_A })
  assert.equal(res.status, 404)
})

test('ring eviction drops the oldest record — a dropped id 404s (not 500)', async () => {
  const app = appFor(['sk-a'], { maxRecords: 1 })
  assert.ok(REQUEST_RING_MAX > 0, 'ring ceiling constant must be a positive bound')
  const first = await streamOne(app)
  await streamOne(app) // pushes the first record out
  const res = await app.request(`/v1/requests/${first.id}`, { headers: AUTH_A })
  assert.equal(res.status, 404)
})

test('records past the TTL 404 (bounded 24h retention by default)', async () => {
  assert.equal(REQUEST_TTL_MS, 24 * 60 * 60 * 1000)
  const app = appFor(['sk-a'], { ttlMs: 1 })
  const { id } = await streamOne(app)
  await new Promise((r) => setTimeout(r, 10))
  const res = await app.request(`/v1/requests/${id}`, { headers: AUTH_A })
  assert.equal(res.status, 404)
})

test('non-streaming requests are recorded too', async () => {
  const app = appFor(['sk-a'])
  const res = await app.request('/v1/chat/completions', {
    method: 'POST',
    headers: AUTH_A,
    body: JSON.stringify({
      model: 'm1',
      messages: [{ role: 'user', content: 'plain hello' }],
    }),
  })
  assert.equal(res.status, 200)
  const completion = (await res.json()) as { id: string }
  const record = await app.request(`/v1/requests/${completion.id}`, { headers: AUTH_A })
  assert.equal(record.status, 200)
})
