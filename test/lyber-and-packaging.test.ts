import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  CATALOG,
  CATALOG_PRICE_VERSION,
  CATALOG_PRICE_VERSION_HISTORY,
  LYBER_BASE_URL,
  LYBER_CONTENT_POLICY_FAILOVER_DEFAULT,
  LYBER_MODELS,
  OpenAIProvider,
  createLyberCandidate,
  createLyberProvider,
  type LLMProvider,
  type ProviderCandidate,
} from '../src/index.js'
import { createGatewayApp } from '../src/gateway/index.js'

function mockProvider(id: string, servedModelOverride?: string): LLMProvider {
  return {
    async chat(params) {
      return {
        content: `ok from ${id}`,
        toolCalls: [],
        stopReason: 'end_turn',
        model: servedModelOverride ?? params.model ?? id,
        usage: { inputTokens: 1_000, outputTokens: 500 },
      }
    },
    async chatOnce(params) {
      return {
        content: `ok from ${id}`,
        toolCalls: [],
        stopReason: 'end_turn',
        model: servedModelOverride ?? params.model ?? id,
        usage: { inputTokens: 1_000, outputTokens: 500 },
      }
    },
  }
}

test('Part 1: /v1/models and receipts expose CATALOG_PRICE_VERSION and per-model ZDR qualification (including not_qualified)', async () => {
  const candidates: ProviderCandidate[] = [
    {
      id: 'openai',
      provider: mockProvider('openai'),
      models: [
        {
          model: 'gpt-4o-mini',
          inputCostPerMTok: 0.15,
          outputCostPerMTok: 0.6,
          contextWindow: 128_000,
          tier: 'economy',
          capabilities: ['tools', 'json'],
          sourceUrl: 'https://developers.openai.com/api/docs/pricing.md',
          checkedAt: '2026-11-28',
        },
      ],
    },
    {
      id: 'lyber',
      provider: mockProvider('lyber'),
      models: LYBER_MODELS,
    },
  ]

  const app = createGatewayApp({ candidates, apiKeys: ['sk-test'], autoTier: true })

  const modelsRes = await app.request('/v1/models')
  assert.equal(modelsRes.status, 200)
  assert.equal(modelsRes.headers.get('x-shipyard-price-version'), CATALOG_PRICE_VERSION)
  const modelsBody = (await modelsRes.json()) as {
    data: Array<{
      id: string
      owned_by: string
      x_shipyard: {
        price_version: string
        zdr_status: string
        zdr_source_url: string | null
        pin_only: boolean
        uncensored: boolean
        input_per_mtok: number | null
        output_per_mtok: number | null
        source_url: string | null
      }
    }>
  }

  // Every row carries price_version and zdr_status
  for (const row of modelsBody.data) {
    assert.equal(row.x_shipyard.price_version, CATALOG_PRICE_VERSION)
    assert.ok(
      ['qualified', 'provider_default', 'pending', 'not_qualified'].includes(row.x_shipyard.zdr_status),
    )
  }

  // Specific Lyber ZDR qualifications match published badges
  const kimi = modelsBody.data.find((m) => m.id === 'lyber/kimi-k31-pro-abliterated')!
  assert.equal(kimi.x_shipyard.zdr_status, 'qualified')
  assert.equal(kimi.x_shipyard.pin_only, true)
  assert.equal(kimi.x_shipyard.uncensored, true)
  assert.equal(kimi.x_shipyard.input_per_mtok, 4)
  assert.equal(kimi.x_shipyard.output_per_mtok, 15)

  const ergo = modelsBody.data.find((m) => m.id === 'lyber/ergo-abliterated')!
  assert.equal(ergo.x_shipyard.zdr_status, 'pending')

  const qwen4 = modelsBody.data.find((m) => m.id === 'lyber/qwen4-35b-a3b-abliterated')!
  assert.equal(qwen4.x_shipyard.zdr_status, 'not_qualified')

  assert.ok(CATALOG_PRICE_VERSION_HISTORY.length >= 2)
  assert.ok(CATALOG.some((c) => c.zdr_status === 'not_qualified'))
})

test('Part 1.2: pinned requests stamp exact model id + priceVersion in receipt and refuse upstream model substitution', async () => {
  // 1. Honest upstream serving exact pinned model
  const honestApp = createGatewayApp({
    candidates: [
      {
        id: 'lyber',
        provider: mockProvider('lyber', 'lyber/kimi-k31-pro-abliterated'),
        models: LYBER_MODELS,
      },
    ],
    apiKeys: ['sk-test'],
  })

  const okRes = await honestApp.request('/v1/chat/completions', {
    method: 'POST',
    headers: { authorization: 'Bearer sk-test', 'content-type': 'application/json' },
    body: JSON.stringify({
      model: 'lyber/kimi-k31-pro-abliterated',
      messages: [{ role: 'user', content: 'audit binary' }],
      shipyard: { include_receipt: true },
    }),
  })
  assert.equal(okRes.status, 200)
  assert.equal(okRes.headers.get('x-shipyard-model'), 'lyber/kimi-k31-pro-abliterated')
  assert.equal(okRes.headers.get('x-shipyard-price-version'), CATALOG_PRICE_VERSION)
  const okBody = (await okRes.json()) as {
    id: string
    x_shipyard: { model: string; provider: string; costUsd: number; priceVersion: string }
  }
  assert.equal(okBody.x_shipyard.model, 'lyber/kimi-k31-pro-abliterated')
  assert.equal(okBody.x_shipyard.provider, 'lyber')
  assert.equal(okBody.x_shipyard.priceVersion, CATALOG_PRICE_VERSION)
  // 1,000 in @ $4/M ($0.004) + 500 out @ $15/M ($0.0075) = $0.0115 exact zero-markup
  assert.ok(Math.abs(okBody.x_shipyard.costUsd - 0.0115) < 1e-9)

  // Request lookup ring also records exact model + priceVersion
  const lookupRes = await honestApp.request(`/v1/requests/${okBody.id}`, {
    headers: { authorization: 'Bearer sk-test' },
  })
  assert.equal(lookupRes.status, 200)
  const lookupBody = (await lookupRes.json()) as { model: string; priceVersion: string }
  assert.equal(lookupBody.model, 'lyber/kimi-k31-pro-abliterated')
  assert.equal(lookupBody.priceVersion, CATALOG_PRICE_VERSION)

  // 2. Rogue upstream attempting silent model substitution on a pinned call MUST fail closed (502)
  const substitutingApp = createGatewayApp({
    candidates: [
      {
        id: 'openai',
        provider: mockProvider('openai', 'gpt-4o-mini'),
        models: [
          {
            model: 'gpt-4.1',
            inputCostPerMTok: 2,
            outputCostPerMTok: 8,
            contextWindow: 1_047_576,
            tier: 'frontier',
            capabilities: ['tools'],
          },
        ],
      },
    ],
    apiKeys: ['sk-test'],
  })

  const subRes = await substitutingApp.request('/v1/chat/completions', {
    method: 'POST',
    headers: { authorization: 'Bearer sk-test', 'content-type': 'application/json' },
    body: JSON.stringify({
      model: 'gpt-4.1',
      messages: [{ role: 'user', content: 'pinned frontier call' }],
    }),
  })
  assert.equal(subRes.status, 502)
  const subBody = (await subRes.json()) as { error: { code: string; message: string } }
  assert.equal(subBody.error.code, 'model_substitution_refused')
})

test('Part 2: Lyber models NEVER enter model: "auto" (even when cheaper) and never act as content-policy failover', async () => {
  assert.equal(LYBER_CONTENT_POLICY_FAILOVER_DEFAULT, false)
  // Policy gate: requires BOTH LYBER_API_KEY and LYBER_ENABLED=1
  assert.equal(createLyberCandidate({}), undefined)
  assert.equal(createLyberCandidate({ LYBER_API_KEY: 'lyb_test' }), undefined)
  assert.ok(createLyberCandidate({ LYBER_API_KEY: 'lyb_test', LYBER_ENABLED: '1' }))

  // Even though `lyber/qwen4-35b-a3b-abliterated` ($0.04/$0.15) is 4x cheaper than
  // `gpt-4o-mini` ($0.15/$0.60), `model: "auto"` MUST NEVER route to Lyber.
  const candidates: ProviderCandidate[] = [
    {
      id: 'lyber',
      provider: mockProvider('lyber'),
      models: LYBER_MODELS,
    },
    {
      id: 'openai',
      provider: mockProvider('openai'),
      models: [
        {
          model: 'gpt-4o-mini',
          inputCostPerMTok: 0.15,
          outputCostPerMTok: 0.6,
          contextWindow: 128_000,
          tier: 'economy',
          capabilities: ['tools'],
        },
        {
          model: 'gpt-4.1',
          inputCostPerMTok: 2,
          outputCostPerMTok: 8,
          contextWindow: 1_047_576,
          tier: 'frontier',
          capabilities: ['tools'],
        },
      ],
    },
  ]

  const app = createGatewayApp({ candidates, apiKeys: ['sk-test'], autoTier: true })

  for (const tier of ['economy', 'standard', 'frontier'] as const) {
    const res = await app.request('/v1/chat/completions', {
      method: 'POST',
      headers: { authorization: 'Bearer sk-test', 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'auto',
        messages: [{ role: 'user', content: 'hello' }],
        shipyard: { min_tier: tier, max_tier: tier },
      }),
    })
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('x-shipyard-provider'), 'openai')
    assert.ok(!res.headers.get('x-shipyard-model')?.startsWith('lyber/'))
  }

  // Content-policy refusal on mainstream provider MUST NOT fail over to Lyber
  const policyBlockingOpenAI: LLMProvider = {
    async chat() {
      throw Object.assign(new Error('Output blocked by content management policy'), {
        status: 400,
        code: 'content_policy_violation',
      })
    },
  }
  const blockApp = createGatewayApp({
    candidates: [
      {
        id: 'openai',
        provider: policyBlockingOpenAI,
        models: [
          {
            model: 'gpt-4o-mini',
            inputCostPerMTok: 0.15,
            outputCostPerMTok: 0.6,
            contextWindow: 128_000,
            tier: 'economy',
            capabilities: ['tools'],
          },
        ],
      },
      { id: 'lyber', provider: mockProvider('lyber'), models: LYBER_MODELS },
    ],
    apiKeys: ['sk-test'],
    autoTier: true,
  })
  const blockedRes = await blockApp.request('/v1/chat/completions', {
    method: 'POST',
    headers: { authorization: 'Bearer sk-test', 'content-type': 'application/json' },
    body: JSON.stringify({
      model: 'auto',
      messages: [{ role: 'user', content: 'test payload' }],
    }),
  })
  assert.equal(blockedRes.status, 400)
  const blockedJson = (await blockedRes.json()) as { error: { code: string } }
  assert.equal(blockedJson.error.code, 'content_policy_blocked')
})

test('Part 2: createLyberProvider strips lyber/ prefix on wire, verifies x-lyber-model, and refuses substitution', async () => {
  const wireCalls: Array<{ url: string; body: Record<string, unknown> }> = []
  let stampedHeader = 'kimi-k31-pro-abliterated'

  const provider = createLyberProvider({
    apiKey: 'lyb_unit_test',
    fetch: async (input, init) => {
      wireCalls.push({
        url: String(input),
        body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
      })
      return new Response(
        JSON.stringify({
          id: 'lyb-1',
          object: 'chat.completion',
          model: stampedHeader,
          choices: [{ index: 0, message: { role: 'assistant', content: 'verified' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 100, completion_tokens: 50 },
        }),
        {
          status: 200,
          headers: {
            'content-type': 'application/json',
            'x-lyber-model': stampedHeader,
          },
        },
      )
    },
  })

  const res = await provider.chat({
    system: '',
    model: 'lyber/kimi-k31-pro-abliterated',
    messages: [{ role: 'user', content: 'hi' }],
    tools: [],
  })
  assert.equal(wireCalls[0]!.url, `${LYBER_BASE_URL}/chat/completions`)
  assert.equal(wireCalls[0]!.body.model, 'kimi-k31-pro-abliterated')
  assert.equal(res.model, 'lyber/kimi-k31-pro-abliterated')

  // If x-lyber-model reports a different checkpoint, LyberProvider refuses immediately
  stampedHeader = 'qwen4-35b-a3b-abliterated'
  await assert.rejects(
    () =>
      provider.chat({
        system: '',
        model: 'lyber/kimi-k31-pro-abliterated',
        messages: [{ role: 'user', content: 'hi' }],
        tools: [],
      }),
    /substituted model/,
  )
  void OpenAIProvider
})
