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
const { MAX_PLAYGROUND_MODELS, pickModels, emptyPlaygroundCard, applyFrame } = await import(
  '../examples/chat-portal/public/src/playground-core.js'
)

test('GET /playground serves 200 with operatorTokens set and no bearer (app-level route)', async () => {
  const res = await app.request('/playground')
  assert.equal(res.status, 200, 'app-level registration must win over the operator catch-all')
  const html = await res.text()
  assert.ok(html.includes('id="prompt"'), 'prompt input present')
  assert.ok(html.includes('/v1/chat/completions'), 'runs through the real (billed) gateway endpoint')
  assert.ok(html.includes('/playground-core.js'), 'client logic loads the shared playground core module')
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
