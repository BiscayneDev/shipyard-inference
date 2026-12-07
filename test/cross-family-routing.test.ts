import { test } from 'node:test'
import assert from 'node:assert/strict'
import { inferModelFamily, type LLMProvider, type ProviderCandidate } from '../src/index.js'
import { createGatewayApp } from '../src/gateway/index.js'

function mockProvider(id: string): LLMProvider {
  return {
    async chat(params) {
      return {
        content: `served by ${params.model}`,
        toolCalls: [],
        stopReason: 'end_turn',
        model: params.model,
        usage: { inputTokens: 200, outputTokens: 50 },
      }
    },
    async chatOnce(params) {
      return {
        content: `served by ${params.model}`,
        toolCalls: [],
        stopReason: 'end_turn',
        model: params.model,
        usage: { inputTokens: 200, outputTokens: 50 },
      }
    },
  }
}

test('inferModelFamily maps aggregator and direct model slugs accurately', () => {
  assert.equal(inferModelFamily('anthropic/claude-sonnet-5'), 'claude')
  assert.equal(inferModelFamily('claude-sonnet-4-6'), 'claude')
  assert.equal(inferModelFamily('openai-main/gpt-5'), 'openai')
  assert.equal(inferModelFamily('gpt-4.1'), 'openai')
  assert.equal(inferModelFamily('o3-mini'), 'openai')
  assert.equal(inferModelFamily('deepseek/deepseek-chat-v3'), 'deepseek')
  assert.equal(inferModelFamily('nousresearch/hermes-4-405b'), 'hermes')
  assert.equal(inferModelFamily('google/gemini-2.5-pro'), 'gemini')
})

test('shipyard.exclude_families picks a genuinely different model family even inside a single multi-family provider (hopscotch)', async () => {
  const candidates: ProviderCandidate[] = [
    {
      id: 'hopscotch',
      provider: mockProvider('hopscotch'),
      models: [
        {
          model: 'anthropic/claude-haiku-4-5-20251001',
          inputCostPerMTok: 0.1,
          outputCostPerMTok: 0.5,
          contextWindow: 200_000,
          tier: 'standard',
          capabilities: ['tools', 'json'],
        },
        {
          model: 'openai-main/gpt-5',
          inputCostPerMTok: 1.25,
          outputCostPerMTok: 10,
          contextWindow: 400_000,
          tier: 'standard',
          capabilities: ['tools', 'json'],
        },
      ],
    },
  ]

  const app = createGatewayApp({ candidates, apiKeys: ['sk-test'], autoTier: true })

  // Without exclude_families, cheaper Claude wins
  const baseRes = await app.request('/v1/chat/completions', {
    method: 'POST',
    headers: { authorization: 'Bearer sk-test', 'content-type': 'application/json' },
    body: JSON.stringify({
      model: 'auto',
      messages: [{ role: 'user', content: 'Draft plan' }],
      shipyard: { min_tier: 'standard', max_tier: 'standard' },
    }),
  })
  assert.equal(baseRes.status, 200)
  assert.equal(baseRes.headers.get('x-shipyard-model'), 'anthropic/claude-haiku-4-5-20251001')

  // With exclude_families: ['claude'], OpenAI family wins inside the SAME hopscotch candidate
  const criticRes = await app.request('/v1/chat/completions', {
    method: 'POST',
    headers: { authorization: 'Bearer sk-test', 'content-type': 'application/json' },
    body: JSON.stringify({
      model: 'auto',
      messages: [{ role: 'user', content: 'Critique plan' }],
      shipyard: { min_tier: 'standard', max_tier: 'standard', exclude_families: ['claude'] },
    }),
  })
  assert.equal(criticRes.status, 200)
  assert.equal(criticRes.headers.get('x-shipyard-model'), 'openai-main/gpt-5')
})
