import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { createGatewayApp } from '../src/gateway/server.js'
import { estimateCostUsd } from '../src/router/strategy.js'
import type { LLMChatParams, LLMProvider, LLMResponse } from '../src/types.js'
import type { ModelMetadata, ProviderCandidate } from '../src/router/candidates.js'
import { runReplay } from '../scripts/cache-thrash-replay.mts'

function stubProvider(name: string, failOn?: () => boolean): LLMProvider {
  return {
    async chat(params: LLMChatParams): Promise<LLMResponse> {
      if (failOn?.()) {
        const err = new Error(`${name} upstream 503`)
        ;(err as Error & { status?: number }).status = 503
        throw err
      }
      return {
        content: `ok from ${name}/${params.model}`,
        toolCalls: [],
        stopReason: 'end_turn',
        usage: { inputTokens: 400, outputTokens: 80, cacheReadTokens: 200 },
      }
    },
  }
}

describe('Item 7: opt-in session pinning (x-shipyard-session)', () => {
  it('absent session header/flag preserves default stateless auto behavior (no session headers or receipt)', async () => {
    const candidates: ProviderCandidate[] = [
      {
        id: 'econ-prov',
        provider: stubProvider('econ-prov'),
        models: [
          {
            model: 'econ-m',
            inputCostPerMTok: 0.15,
            outputCostPerMTok: 0.6,
            cacheReadCostPerMTok: 0.075,
            contextWindow: 128_000,
            tier: 'economy',
            capabilities: ['tools'],
          },
        ],
      },
      {
        id: 'std-prov',
        provider: stubProvider('std-prov'),
        models: [
          {
            model: 'std-m',
            inputCostPerMTok: 0.4,
            outputCostPerMTok: 1.6,
            cacheReadCostPerMTok: 0.1,
            contextWindow: 128_000,
            tier: 'standard',
            capabilities: ['tools'],
          },
        ],
      },
    ]

    const app = createGatewayApp({ candidates, apiKeys: ['sk-test'], autoTier: true })

    // Turn 1 with tools -> standard
    const r1 = await app.request('/v1/chat/completions', {
      method: 'POST',
      headers: { authorization: 'Bearer sk-test', 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'auto',
        messages: [{ role: 'user', content: 'run tool' }],
        tools: [{ type: 'function', function: { name: 't', parameters: {} } }],
      }),
    })
    assert.equal(r1.status, 200)
    assert.equal(r1.headers.get('x-shipyard-model'), 'std-m')
    assert.equal(r1.headers.get('x-shipyard-session'), null)
    const j1 = (await r1.json()) as Record<string, unknown>
    assert.equal(j1.x_shipyard, undefined)

    // Turn 2 without tools & short prompt -> stateless auto drops back to economy
    const r2 = await app.request('/v1/chat/completions', {
      method: 'POST',
      headers: { authorization: 'Bearer sk-test', 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'auto',
        messages: [{ role: 'user', content: 'quick status?' }],
      }),
    })
    assert.equal(r2.status, 200)
    assert.equal(r2.headers.get('x-shipyard-model'), 'econ-m')
  })

  it('x-shipyard-session applies tier hysteresis (no downward thrash) and records failover / escalation reasons', async () => {
    let failStd = false
    const candidates: ProviderCandidate[] = [
      {
        id: 'econ-prov',
        provider: stubProvider('econ-prov'),
        models: [
          {
            model: 'econ-m',
            inputCostPerMTok: 0.15,
            outputCostPerMTok: 0.6,
            cacheReadCostPerMTok: 0.075,
            contextWindow: 128_000,
            tier: 'economy',
            capabilities: ['tools'],
          },
        ],
      },
      {
        id: 'std-prov',
        provider: stubProvider('std-prov', () => failStd),
        models: [
          {
            model: 'std-m',
            inputCostPerMTok: 0.4,
            outputCostPerMTok: 1.6,
            cacheReadCostPerMTok: 0.1,
            contextWindow: 128_000,
            tier: 'standard',
            capabilities: ['tools'],
          },
        ],
      },
      {
        id: 'std-backup',
        provider: stubProvider('std-backup'),
        models: [
          {
            model: 'std-backup-m',
            inputCostPerMTok: 0.5,
            outputCostPerMTok: 2.0,
            cacheReadCostPerMTok: 0.1,
            contextWindow: 128_000,
            tier: 'standard',
            capabilities: ['tools'],
          },
        ],
      },
    ]

    const app = createGatewayApp({ candidates, apiKeys: ['sk-test'], autoTier: true })
    const baseHeaders = {
      authorization: 'Bearer sk-test',
      'content-type': 'application/json',
      'x-shipyard-session': 'sess-abc',
    }

    // Turn 1: economy
    const t1 = await app.request('/v1/chat/completions', {
      method: 'POST',
      headers: baseHeaders,
      body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'hello' }] }),
    })
    assert.equal(t1.headers.get('x-shipyard-model'), 'econ-m')
    assert.equal(t1.headers.get('x-shipyard-session'), 'sess-abc')
    assert.equal(t1.headers.get('x-shipyard-model-change-reason'), null)

    // Turn 2: tools attach -> escalates to standard, records tier_escalation
    const t2 = await app.request('/v1/chat/completions', {
      method: 'POST',
      headers: baseHeaders,
      body: JSON.stringify({
        model: 'auto',
        messages: [{ role: 'user', content: 'inspect repo' }],
        tools: [{ type: 'function', function: { name: 't', parameters: {} } }],
      }),
    })
    assert.equal(t2.headers.get('x-shipyard-model'), 'std-m')
    assert.equal(t2.headers.get('x-shipyard-model-change-reason'), 'tier_escalation')
    const j2 = (await t2.json()) as {
      x_shipyard: { session: { id: string; pinned: boolean; changedReason?: string; previousModel?: string } }
    }
    assert.equal(j2.x_shipyard.session.changedReason, 'tier_escalation')
    assert.equal(j2.x_shipyard.session.previousModel, 'econ-m')

    // Turn 3: short tool-less prompt -> stays pinned on std-m (hysteresis prevents drop to econ-m!)
    const t3 = await app.request('/v1/chat/completions', {
      method: 'POST',
      headers: baseHeaders,
      body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'quick status?' }] }),
    })
    assert.equal(t3.headers.get('x-shipyard-model'), 'std-m')
    assert.equal(t3.headers.get('x-shipyard-model-change-reason'), null)
    const j3 = (await t3.json()) as { x_shipyard: { session: { pinned: boolean } } }
    assert.equal(j3.x_shipyard.session.pinned, true)

    // Turn 4: std-prov fails -> fails over to std-backup-m and records reason=failover
    failStd = true
    const t4 = await app.request('/v1/chat/completions', {
      method: 'POST',
      headers: baseHeaders,
      body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'continue' }] }),
    })
    assert.equal(t4.headers.get('x-shipyard-model'), 'std-backup-m')
    assert.equal(t4.headers.get('x-shipyard-model-change-reason'), 'failover')
  })

  it('cache-aware ranking weighs cacheReadCostPerMTok inside an active session', () => {
    const poorCacheModel: ModelMetadata = {
      model: 'poor-cache',
      inputCostPerMTok: 1.0,
      outputCostPerMTok: 4.0,
      cacheReadCostPerMTok: 0.8, // weak cache discount (80% of input)
      contextWindow: 200_000,
      tier: 'standard',
      capabilities: ['tools'],
    }
    const strongCacheModel: ModelMetadata = {
      model: 'strong-cache',
      inputCostPerMTok: 1.1, // slightly higher cold input
      outputCostPerMTok: 4.0,
      cacheReadCostPerMTok: 0.1, // 10x cache discount
      contextWindow: 200_000,
      tier: 'standard',
      capabilities: ['tools'],
    }

    const longMessage = 'a'.repeat(40_000) // ~10k tokens
    const statelessParams: LLMChatParams = {
      system: '',
      messages: [{ role: 'user', content: longMessage }],
      tools: [],
      maxTokens: 256,
    }
    // Stateless: poorCacheModel is cheaper on a single cold call ($1.00 < $1.10 input)
    assert.ok(estimateCostUsd(poorCacheModel, statelessParams) < estimateCostUsd(strongCacheModel, statelessParams))

    // Active session: strongCacheModel wins because 80% blended cacheRead ($0.30/M) < poorCache ($0.84/M)
    const sessionParams: LLMChatParams = {
      system: '',
      messages: [{ role: 'user', content: longMessage }],
      tools: [],
      maxTokens: 256,
      routingHints: { session: { id: 's1', activeSession: true } },
    }
    assert.ok(estimateCostUsd(strongCacheModel, sessionParams) < estimateCostUsd(poorCacheModel, sessionParams))
  })

  it('20-turn replay: session pinning strictly reduces model switches and raises cached-token share', async () => {
    const baseline = await runReplay({ label: 'stateless' })
    const pinned = await runReplay({ label: 'pinned', sessionHeader: 'replay-test' })
    assert.ok(
      pinned.switches.length < baseline.switches.length,
      `expected fewer switches (${pinned.switches.length} vs ${baseline.switches.length})`,
    )
    assert.ok(
      pinned.cachedTokenSharePct > baseline.cachedTokenSharePct,
      `expected higher cached-token share (${pinned.cachedTokenSharePct}% vs ${baseline.cachedTokenSharePct}%)`,
    )
  })
})
