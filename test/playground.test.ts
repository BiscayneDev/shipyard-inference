import { test } from 'node:test'
import assert from 'node:assert/strict'

// D.1 — the playground: one prompt against up to three picked models side by
// side, cards surfacing TTFT/tokens/costUsd from the x_shipyard receipt. The
// route is an APP-LEVEL registration on the combined app (registered before
// the portal mount and the operator catch-all), so it serves 200 with operator
// tokens set and NO bearer — the app-level-route trap. The client logic is
// mocked below at the portal→gateway boundary (frames only); no live calls.
process.env.SHIPYARD_API_KEYS = 'sk-playground-test'
process.env.SHIPYARD_OPERATOR_TOKEN = 'op-playground-test'
const { default: app } = await import('../app.ts')
const { MAX_PLAYGROUND_MODELS, pickModels, emptyPlaygroundCard, applyFrame, applySseChunk, runModelStream } =
  await import('../examples/chat-portal/public/src/playground-core.js')

test('GET /playground serves 200 with operatorTokens set and no bearer (app-level route)', async () => {
  const res = await app.request('/playground')
  assert.equal(res.status, 200, 'app-level registration must win over the operator catch-all')
  const html = await res.text()
  assert.ok(html.includes('id="prompt"'), 'prompt input present')
  assert.ok(html.includes('runModelStream'), 'page drives the shared transport (one real, billed call per card)')
  assert.ok(html.includes('/playground-core.js'), 'client logic loads the shared playground core module')
  // The endpoint lives in the shared core now, which the page really serves.
  const core = await app.request('/playground-core.js')
  assert.equal(core.status, 200)
  assert.ok((await core.text()).includes('/v1/chat/completions'), 'runs through the real (billed) gateway endpoint')
  // Model options come from the routed candidates at request time — never
  // hardcoded. With no provider keys configured the demo candidates answer.
  assert.ok(html.includes('shipyard-economy'), 'routed-candidate model rendered as an option')
  assert.ok(html.includes('MAX_PLAYGROUND_MODELS'), 'page enforces the three-model limit')
  // 402 unpaid path links to the existing browser payer flow, never reimplements it.
  assert.ok(html.includes('/connect'), '402 challenge points at the existing /connect flow')
})

test('pickModels: a 4th selection is rejected gracefully (limit of three)', () => {
  const options = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }, { id: 'e' }]
  assert.equal(MAX_PLAYGROUND_MODELS, 3)

  const four = pickModels(['a', 'b', 'c', 'd'], options)
  assert.deepEqual(four.models, ['a', 'b', 'c'])
  assert.deepEqual(four.rejected, ['d'], '4th model refused, no throw')

  // Unknown and duplicate selections degrade gracefully too.
  const messy = pickModels(['a', 'nope', 'a', 'b'], options)
  assert.deepEqual(messy.models, ['a', 'b'])
  assert.deepEqual(messy.rejected, ['nope'])

  // Every call site honors an explicit cap.
  const capped = pickModels(['a', 'b'], options, 1)
  assert.deepEqual(capped.models, ['a'])
  assert.deepEqual(capped.rejected, ['b'])
})

test('playground cards surface ttftMs, tokens, and costUsd from the receipt frames', () => {
  const id = 'chatcmpl-playground'
  const frame = (chunk: Record<string, unknown>) => JSON.parse(JSON.stringify(chunk))
  let card = emptyPlaygroundCard()

  // Gateway stream: OpenAI chunk shapes ONLY, x_shipyard rides as a sibling key
  // on a choices:[] chunk (the D.2 trailer) exactly as ttft-trailer.test asserts.
  card = applyFrame(card, frame({
    id,
    object: 'chat.completion.chunk',
    created: 1,
    model: 'shipyard-standard',
    choices: [{ index: 0, delta: { content: 'Hello' }, finish_reason: null }],
  }))
  card = applyFrame(card, frame({
    id,
    object: 'chat.completion.chunk',
    created: 1,
    model: 'shipyard-standard',
    choices: [{ index: 0, delta: { content: ' there' }, finish_reason: null }],
  }))
  card = applyFrame(card, frame({
    id,
    object: 'chat.completion.chunk',
    created: 1,
    model: 'shipyard-standard',
    choices: [],
    usage: { prompt_tokens: 12, completion_tokens: 34, total_tokens: 46 },
  }))
  card = applyFrame(card, frame({
    id,
    object: 'chat.completion.chunk',
    created: 1,
    model: 'shipyard-standard',
    choices: [],
    x_shipyard: { model: 'shipyard-standard', provider: 'demo', costUsd: 0.000741, billed: true, outcome: 'completed', ttftMs: 38, durationMs: 210 },
  }))

  assert.equal(card.ttftMs, 38)
  assert.equal(card.costUsd, 0.000741)
  assert.equal(card.tokens, 46)
  assert.equal(card.text, 'Hello there')

  // Non-OpenAI shapes are never consumed — SSE telemetry rides valid shapes only.
  assert.equal(applyFrame(card, JSON.parse('{"x_shipyard":{"costUsd":0}}')).costUsd, 0.000741, 'bare x_shipyard frame ignored')
  assert.equal(applyFrame(null as never, {} as never), null, 'null card/state is a no-op, never a throw')
})

test('applySseChunk: assembles frames incrementally across partial chunks', () => {
  const payload = JSON.stringify({ choices: [{ index: 0, delta: { content: 'Hello' } }] })
  let card = emptyPlaygroundCard()
  let buf = ''
  const feed = (text: string) => {
    ;({ card, buf } = applySseChunk(card, buf, text))
  }
  // One frame split across two read()s (byte boundary, not frame boundary).
  feed('data: ' + payload.slice(0, 30))
  assert.equal(card.text, '', 'half a frame must not render early')
  feed(payload.slice(30) + '\n\n')
  assert.equal(buf, '', 'the separator is consumed by the parser')
  assert.equal(card.text, 'Hello')
})

test('applySseChunk: flush applies a final frame the stream never terminated with a blank line', () => {
  const tail = JSON.stringify({ choices: [{ index: 0, delta: { content: ' tail' } }] })
  // A truncating upstream ends mid-stream: the last frame never got its \n\n.
  const { card, buf } = applySseChunk(emptyPlaygroundCard(), '', 'data: ' + tail, true)
  assert.equal(card.text, ' tail', 'flush on reader.done applies the unterminated tail frame')
  assert.equal(buf, '', 'flush clears the buffer')
  // Without the flush the tail must NOT be applied early — that's the bug locked out here.
  const pending = applySseChunk(emptyPlaygroundCard(), '', 'data: ' + tail, false)
  assert.equal(pending.card.text, '', 'no flush: unterminated text stays pending')
  assert.equal(pending.buf, 'data: ' + tail)
})

/** A stub Response-like: yields the given byte chunks in order, then `end`. */
function stubStream(chunks: string[], end: unknown): Response {
  const enc = (s: string) => new TextEncoder().encode(s)
  let i = 0
  const body = {
    getReader: () => ({
      read: async () => {
        if (i < chunks.length) return { value: enc(chunks[i++]), done: false }
        if (end === 'done') return { value: undefined, done: true }
        throw end
      },
    }),
  }
  return { status: 200, ok: true, body } as unknown as Response
}

test('runModelStream: a final unterminated frame is flushed when the stream ends', async () => {
  const frame = (text: string) => 'data: ' + JSON.stringify({ choices: [{ index: 0, delta: { content: text } }] }) + '\n'
  // reader.done arrives while the tail frame is still pending (no closing \n\n).
  const res = await runModelStream({
    model: 'shipyard-standard',
    prompt: 'hi',
    fetchFn: async () => stubStream([frame('forward '), frame('tail without blank line')], 'done'),
  })
  assert.equal(res.status, 'ok')
  assert.equal(res.card.text, 'forward tail without blank line', 'truncated upstream still renders its last frame')
})

test('runModelStream: a mid-stream abort keeps what arrived, reports the error, never throws', async () => {
  const frame = 'data: ' + JSON.stringify({ choices: [{ index: 0, delta: { content: 'partial' } }] }) + '\n\n'
  const res = await runModelStream({
    model: 'shipyard-standard',
    prompt: 'hi',
    fetchFn: async () => stubStream([frame], new Error('stream aborted')),
  })
  assert.equal(res.status, 'error', 'abort surfaces as a status, not a thrown exception')
  assert.match(res.error!.message, /aborted/)
  assert.equal(res.card.text, 'partial', 'the page renders what arrived before the abort')
  assert.equal(res.card.tokens, null, 'un-received usage/tokens stay null, not NaN')
})

test('auto chat streams text, includes prior turns and uses receipt metadata for the routed model', async () => {
  const history = [{ role: 'user', content: 'hello' }, { role: 'assistant', content: 'hi' }]
  const updates: string[] = []
  const receipt = { model: 'actual', provider: 'backup', failover: { reason: 'rate_limited' }, durationMs: 381, billed: false }
  const res = await runModelStream({
    model: 'auto', prompt: 'next', history, onText: (text: string) => updates.push(text),
    fetchFn: async (_: string, init: RequestInit) => {
      const req = JSON.parse(String(init.body))
      assert.equal(req.model, 'auto')
      assert.deepEqual(req.messages, [...history, { role: 'user', content: 'next' }])
      return stubStream([
        'data: {"choices":[{"delta":{"content":"response"}}]}\n\n',
        'data: ' + JSON.stringify({ choices: [], x_shipyard: receipt }) + '\n\n',
      ], 'done')
    },
  })
  assert.equal(res.status, 'ok')
  assert.deepEqual(updates, ['response'])
  assert.deepEqual(res.card, { ...emptyPlaygroundCard(), ...receipt, text: 'response' })
})
