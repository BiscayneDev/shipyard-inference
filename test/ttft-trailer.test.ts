import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { AbortSignal as NodeAbortSignal } from 'node:abort_controller'
import { createGatewayApp } from '../src/gateway/index.js'
import type { LLMStreamEvent, LLMProvider } from '../src/index.js'
import { candidate, model, streamingProvider } from './helpers.js'

const auth = { authorization: 'Bearer k', 'content-type': 'application/json' }

function parseSSE(body: string): Array<Record<string, unknown>> {
  return body
    .split('\n')
    .filter((l) => l.startsWith('data: '))
    .map((l) => l.slice(6).trim())
    .filter((d) => d !== '[DONE]')
    .map((d) => JSON.parse(d) as Record<string, unknown>)
}

function appWith(events: LLMStreamEvent[]) {
  return createGatewayApp({
    candidates: [
      candidate('prov', streamingProvider(events), [model('m', { inputCostPerMTok: 1, outputCostPerMTok: 1 })]),
    ],
    apiKeys: ['k'],
  })
}

const twoChunkEvents: LLMStreamEvent[] = [
  { type: 'text_delta', text: 'first token' },
  { type: 'text_delta', text: ' and more' },
  { type: 'done', response: { content: 'first token and more', toolCalls: [], stopReason: 'end_turn', usage: { inputTokens: 5, outputTokens: 4 } } },
]

test('two-chunk stream: the x_shipyard trailer carries ttftMs and durationMs', async () => {
  const app = appWith(twoChunkEvents)
  const res = await app.request('/v1/chat/completions', {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ model: 'm', messages: [{ role: 'user', content: 'hi' }], stream: true }),
  })
  assert.equal(res.status, 200)
  const chunks = parseSSE(await res.text())
  const trailer = chunks.find((c) => c.x_shipyard !== undefined)
  assert.ok(trailer, 'expected an x_shipyard trailer chunk')
  // Trailer must remain a VALID OpenAI chunk shape: x_shipyard rides as a
  // sibling key on a choices-carrying chunk, never as a bare frame.
  assert.equal(trailer!.object, 'chat.completion.chunk')
  assert.ok(Array.isArray(trailer!.choices))
  assert.equal((trailer!.x_shipyard as { id?: string }).id, undefined)
  const receipt = trailer!.x_shipyard as { ttftMs?: number | null; durationMs?: number }
  assert.equal(typeof receipt.ttftMs, 'number')
  assert.ok(receipt.ttftMs! >= 0)
  assert.equal(typeof receipt.durationMs, 'number')
  assert.ok(receipt.durationMs! >= receipt.ttftMs!)
})

test('abort before any token flushes → ttftMs is null', async () => {
  // A provider that emits NOTHING until the request is aborted — the client
  // disconnects pre-token, so no content was ever flushed.
  const silentUntilAbort: LLMProvider = {
    async chat() {
      return { content: '', toolCalls: [], stopReason: 'end_turn' }
    },
    async *chatStream(_params, opts) {
      const signal: NodeAbortSignal | undefined = opts?.signal
      await new Promise<void>((resolve) => {
        if (!signal || signal.aborted) resolve()
        else signal.addEventListener('abort', () => resolve(), { once: true })
      })
      // ends without yielding — nothing reached the client
      return
    },
  }
  const app = createGatewayApp({
    candidates: [candidate('silent', silentUntilAbort, [model('m')])],
    apiKeys: ['k'],
  })
  const controller = new AbortController()
  const res = await app.request('/v1/chat/completions', {
    method: 'POST',
    headers: auth,
    signal: controller.signal,
    body: JSON.stringify({ model: 'm', messages: [{ role: 'user', content: 'hi' }], stream: true }),
  })
  assert.equal(res.status, 200)
  await new Promise((r) => setTimeout(r, 10))
  controller.abort()
  const text = await res.text()
  const chunks = parseSSE(text)
  const trailer = chunks.find((c) => c.x_shipyard !== undefined)
  assert.ok(trailer, 'expected the end-of-stream trailer even on a pre-token abort')
  const receipt = trailer!.x_shipyard as { ttftMs?: number | null }
  assert.equal(receipt.ttftMs, null)
})

test('timings are mirrored onto the retained request record (GET /v1/requests/:id)', async (t) => {
  // Make separate clock reads observably different even on a fast runner.
  let now = Date.now()
  t.mock.method(Date, 'now', () => ++now)
  const app = appWith(twoChunkEvents)
  const res = await app.request('/v1/chat/completions', {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ model: 'm', messages: [{ role: 'user', content: 'hi' }], stream: true }),
  })
  assert.equal(res.status, 200)
  const chunks = parseSSE(await res.text())
  const trailer = chunks.find((c) => c.x_shipyard !== undefined)!
  const id = String(trailer.id)
  const lookup = await app.request(`/v1/requests/${id}`, { headers: auth })
  assert.equal(lookup.status, 200)
  const record = (await lookup.json()) as {
    ttftMs?: number | null
    durationMs?: number
  }
  assert.equal(typeof record.ttftMs, 'number')
  assert.equal(typeof record.durationMs, 'number')
  const receipt = trailer.x_shipyard as { ttftMs?: number | null; durationMs?: number }
  assert.equal(record.ttftMs, receipt.ttftMs)
  assert.equal(record.durationMs, receipt.durationMs)
})
