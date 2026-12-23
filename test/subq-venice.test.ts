import test from 'node:test'
import assert from 'node:assert/strict'
import { createGatewayApp } from '../src/gateway/index.js'
import { additionalChatCandidates } from '../src/providers/subq-venice.js'
import { resolveModelList } from '../src/gateway/config.js'
import { isCapable } from '../src/router/capabilities.js'

const env = { SUBQ_API_KEY: 'test-subq', VENICE_API_KEY: 'test-venice' }
const params = { system: '', messages: [{ role: 'user' as const, content: 'hello' }], tools: [] }

test('credentials and early access determine advertised routes', () => {
  assert.deepEqual(additionalChatCandidates({ OPENAI_API_KEY: 'unused', VENICE_API_KEY: ' ' }), [])
  const candidates = additionalChatCandidates(env)
  const list = resolveModelList({ candidates })
  const entry = (id: string) => list.find(m => m.id === id)?.x_shipyard
  assert.equal(entry('subq-savant-1.4')?.context_window, 4_000_000)
  assert.equal(entry('subq-savant-1.5'), undefined)
  assert.equal(entry('subq-snap-1.3'), undefined)
  assert.equal(entry('venice-uncensored-1-2')?.uncensored, true)
  assert.equal(entry('venice-uncensored-1-2')?.pin_only, true)
  assert.equal(entry('deepseek-v4-1-flash-1214')?.cache_read_per_mtok, 0.0075)
  assert.equal(entry('claude-sonnet-4-6'), undefined)
  assert.equal(entry('grok-4-7'), undefined)
  assert.ok(!list.some(m => m.id.startsWith('e2ee-')))
  const enabled = additionalChatCandidates({ ...env, SUBQ_ENABLE_SAVANT_15: 'true' })
  const metas = enabled.flatMap(c => c.models ?? [])
  assert.equal(metas.find(m => m.model === 'subq-savant-1.5')?.pinOnly, true)
  for (const m of metas) {
    if (m.uncensored || m.pinOnly) assert.equal(isCapable(m, undefined, params), false)
  }
})

test('chat pins go to the right upstream with isolated keys and exact IDs', async () => {
  const calls: string[][] = []
  const app = createGatewayApp({ candidates: additionalChatCandidates(env, async (url, init) => {
    const { model } = JSON.parse(String(init?.body))
    calls.push([String(url), new Headers(init?.headers).get('authorization')!, model])
    return Response.json({ model, choices: [{ message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 12, prompt_tokens_details: { cached_tokens: 4 }, completion_tokens: 9 } })
  }) })
  for (const model of ['subq-savant-1.4', 'venice-uncensored-1-2']) {
    const response = await app.request('/v1/chat/completions', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model, messages: params.messages }),
    })
    const body = await response.json()
    assert.equal(response.status, 200, JSON.stringify(body))
    assert.equal(body.model, model)
    assert.equal(body.usage.completion_tokens, 9)
  }
  assert.deepEqual(calls, [
    ['https://api.subq.ai/v1/chat/completions', 'Bearer test-subq', 'subq-savant-1.4'],
    ['https://api.venice.ai/api/v1/chat/completions', 'Bearer test-venice', 'venice-uncensored-1-2'],
  ])
})

test('unavailable preview and text-only pins never become paid fallback calls', async () => {
  let attempts = 0
  const app = createGatewayApp({ candidates: additionalChatCandidates(env, async () => {
    attempts++
    return Response.json({})
  }) })
  for (const [model, content] of [
    ['subq-savant-1.5', 'hello'],
    ['subq-savant-1.4', [{ type: 'image_url', image_url: { url: 'https://example.com/image.png' } }]],
  ]) {
    const res = await app.request('/v1/chat/completions', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model, messages: [{ role: 'user', content }] }),
    })
    assert.equal(res.status, 400)
  }
  assert.equal(attempts, 0)
})

test('streaming reports cached prompt and billed output tokens for both routes', async () => {
  const candidates = additionalChatCandidates(env, async (_url, init) => {
    const request = JSON.parse(String(init?.body))
    assert.equal(request.stream, true)
    const chunks = [
      { choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] },
      { choices: [], usage: { prompt_tokens: 12, prompt_tokens_details: { cached_tokens: 4 }, completion_tokens: 9 } },
    ]
    return new Response(chunks.map(chunk => 'data: ' + JSON.stringify(chunk) + '\n\n').join('') + 'data: [DONE]\n\n',
      { headers: { 'content-type': 'text/event-stream' } })
  })
  for (const { provider } of candidates) {
    const events = []
    for await (const event of provider.chatStream!(params)) events.push(event)
    assert.equal(events[0].text, 'ok')
    assert.deepEqual(events.at(-1).response.usage, { inputTokens: 8, cacheReadTokens: 4, outputTokens: 9 })
  }
})
