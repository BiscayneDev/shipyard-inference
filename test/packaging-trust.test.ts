import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  CATALOG,
  CATALOG_PRICE_VERSION,
  CATALOG_PRICE_VERSION_HISTORY,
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

test('Part 1.1 & 1.3: /v1/models and CATALOG expose CATALOG_PRICE_VERSION and per-model ZDR qualification (including not_qualified)', async () => {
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
      id: 'openrouter',
      provider: mockProvider('openrouter'),
      models: [
        {
          model: 'nousresearch/hermes-4-405b',
          inputCostPerMTok: 1,
          outputCostPerMTok: 3,
          contextWindow: 131_072,
          tier: 'standard',
          capabilities: ['tools', 'json', 'reasoning'],
          sourceUrl: 'https://openrouter.ai/api/v1/models',
          checkedAt: '2026-11-28',
        },
      ],
    },
  ]

  const app = createGatewayApp({ candidates, apiKeys: ['sk-test'], autoTier: true })
  const modelsRes = await app.request('/v1/models')
  assert.equal(modelsRes.status, 200)
  assert.equal(modelsRes.headers.get('x-shipyard-price-version'), CATALOG_PRICE_VERSION)

  const modelsBody = (await modelsRes.json()) as {
    data: Array<{
      id: string
      x_shipyard: {
        price_version: string
        zdr_status: string
        zdr_source_url: string | null
      }
    }>
  }

  for (const row of modelsBody.data) {
    assert.equal(row.x_shipyard.price_version, CATALOG_PRICE_VERSION)
    assert.ok(
      ['qualified', 'provider_default', 'pending', 'not_qualified'].includes(
        row.x_shipyard.zdr_status,
      ),
    )
  }

  const hermes = modelsBody.data.find((m) => m.id === 'nousresearch/hermes-4-405b')!
  assert.equal(hermes.x_shipyard.zdr_status, 'not_qualified')

  assert.ok(CATALOG_PRICE_VERSION_HISTORY.length >= 2)
  assert.ok(CATALOG.some((c) => c.zdr_status === 'qualified'))
  assert.ok(CATALOG.some((c) => c.zdr_status === 'provider_default'))
  assert.ok(CATALOG.some((c) => c.zdr_status === 'not_qualified'))
})

test('Part 1.2: pinned requests stamp exact model id + priceVersion in receipt and refuse silent model substitution', async () => {
  const honestApp = createGatewayApp({
    candidates: [
      {
        id: 'openai',
        provider: mockProvider('openai', 'gpt-4.1-2025-04-14'),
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

  const okRes = await honestApp.request('/v1/chat/completions', {
    method: 'POST',
    headers: { authorization: 'Bearer sk-test', 'content-type': 'application/json' },
    body: JSON.stringify({
      model: 'gpt-4.1',
      messages: [{ role: 'user', content: 'verify receipt' }],
      shipyard: { include_receipt: true },
    }),
  })
  assert.equal(okRes.status, 200)
  assert.equal(okRes.headers.get('x-shipyard-model'), 'gpt-4.1')
  assert.equal(okRes.headers.get('x-shipyard-price-version'), CATALOG_PRICE_VERSION)
  const okBody = (await okRes.json()) as {
    id: string
    x_shipyard: { model: string; provider: string; costUsd: number; priceVersion: string }
  }
  assert.equal(okBody.x_shipyard.model, 'gpt-4.1')
  assert.equal(okBody.x_shipyard.provider, 'openai')
  assert.equal(okBody.x_shipyard.priceVersion, CATALOG_PRICE_VERSION)
  // 1,000 in @ $2/M ($0.002) + 500 out @ $8/M ($0.004) = $0.006
  assert.ok(Math.abs(okBody.x_shipyard.costUsd - 0.006) < 1e-9)

  const lookupRes = await honestApp.request(`/v1/requests/${okBody.id}`, {
    headers: { authorization: 'Bearer sk-test' },
  })
  assert.equal(lookupRes.status, 200)
  const lookupBody = (await lookupRes.json()) as { model: string; priceVersion: string }
  assert.equal(lookupBody.model, 'gpt-4.1')
  assert.equal(lookupBody.priceVersion, CATALOG_PRICE_VERSION)

  // Rogue upstream returning a different model (`gpt-4o-mini` instead of pinned `gpt-4.1`) MUST fail closed (502)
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
