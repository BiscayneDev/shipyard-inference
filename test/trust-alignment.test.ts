import { test } from 'node:test'
import assert from 'node:assert/strict'
import OpenAI from 'openai'
import { createGatewayApp } from '../src/gateway/index.js'
import { MemoryApiKeyStore } from '../src/gateway/keys.js'
import { MemoryCreditStore } from '../src/tender/credit-store.js'
import { TelemetryHub } from '../src/operator/hub.js'
import { computeActualCostUsd } from '../src/router/pricing.js'
import { DIRECT_ANTHROPIC_MODELS, DIRECT_OPENAI_MODELS } from '../src/catalog/models.js'
import { HOPSCOTCH_MODELS } from '../src/providers/hopscotch.js'
import { candidate, mockProvider, staticProvider } from './helpers.js'

// ── Item 3: Zero-markup alignment ───────────────────────────────────────────

test('zero-markup: metered request drawdown equals upstream costUsd exactly (no multiplier)', async () => {
  const store = new MemoryApiKeyStore()
  const credits = new MemoryCreditStore()
  const haikuMeta = DIRECT_ANTHROPIC_MODELS.find((m) => m.model === 'claude-haiku-4-5')!
  const usage = {
    inputTokens: 12_345,
    outputTokens: 678,
    cacheReadTokens: 4_000,
    cacheWriteTokens: 1_000,
  }
  const expectedUpstreamCost = computeActualCostUsd(haikuMeta, usage)!
  assert.ok(expectedUpstreamCost > 0)

  const gw = createGatewayApp({
    candidates: [
      candidate(
        'anthropic',
        mockProvider(() => ({
          content: 'exact meter reply',
          toolCalls: [],
          stopReason: 'end_turn',
          usage,
        })),
        [haikuMeta],
      ),
    ],
    keyStore: store,
    creditStore: credits,
  })

  const { key, account } = await store.issue(
    { wallet: 'ZeroMarkupWallet111111111111111111111111111', label: 'zero-markup' },
    Date.now(),
  )
  const initialBalance = 5.0
  await credits.accrue({
    account: account.userId,
    amountUsd: initialBalance,
    placementId: 'topup',
    line: 'topup 5 USDC',
    requestId: 'fund_zero_markup',
    at: Date.now(),
  })

  const res = await gw.request('/v1/chat/completions', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${key}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      model: 'claude-haiku-4-5',
      messages: [{ role: 'user', content: 'verify exact drawdown' }],
    }),
  })
  assert.equal(res.status, 200)

  const headerCost = Number(res.headers.get('x-shipyard-cost-usd'))
  const remainingBalance = await credits.balance(account.userId)
  const debitedAmount = initialBalance - remainingBalance

  // Exact equality to floating-point precision: 0% markup / multiplier = 1.0
  assert.ok(
    Math.abs(headerCost - expectedUpstreamCost) < 1e-12,
    `header cost ${headerCost} !== upstream cost ${expectedUpstreamCost}`,
  )
  assert.ok(
    Math.abs(debitedAmount - expectedUpstreamCost) < 1e-12,
    `drawdown ${debitedAmount} !== upstream cost ${expectedUpstreamCost} (ratio=${debitedAmount / expectedUpstreamCost})`,
  )
})

test('zero-markup: TelemetryHub defaults marginPct to 0 (modeled revenue === cost) and honors override', async () => {
  const defaultHub = new TelemetryHub()
  assert.equal(defaultHub.marginPct, 0)
  await defaultHub.ingest('test', [
    {
      kind: 'request',
      at: Date.now(),
      provider: 'anthropic',
      model: 'claude-haiku-4-5',
      inputTokens: 1_000,
      outputTokens: 1_000,
      actualCostUsd: 0.006,
      baselineCostUsd: 0.018,
      savedUsd: 0.012,
      latencyMs: 100,
    },
  ])
  const ov0 = defaultHub.overview(60_000)
  assert.equal(ov0.revenueUsd, ov0.actualCostUsd)
  assert.equal(ov0.marginUsd, 0)

  const overrideHub = new TelemetryHub({ marginPct: 15 })
  assert.equal(overrideHub.marginPct, 15)
  await overrideHub.ingest('test', [
    {
      kind: 'request',
      at: Date.now(),
      provider: 'anthropic',
      model: 'claude-haiku-4-5',
      inputTokens: 1_000,
      outputTokens: 1_000,
      actualCostUsd: 0.006,
      baselineCostUsd: 0.018,
      savedUsd: 0.012,
      latencyMs: 100,
    },
  ])
  const ov15 = overrideHub.overview(60_000)
  assert.ok(Math.abs(ov15.revenueUsd - 0.006 * 1.15) < 1e-12)
})

test('zero-markup: /pricing and /pricing.md state the zero-markup drawdown rule without ad/revenue claims', async () => {
  process.env.SHIPYARD_API_KEYS = 'sk-trust-test'
  const { default: app } = await import('../app.ts')

  const htmlRes = await app.request('/pricing')
  assert.equal(htmlRes.status, 200)
  const html = await htmlRes.text()
  assert.ok(html.includes('No markup: each call draws down the metered provider rate.'))
  assert.ok(!/sponsored placement/i.test(html))

  const mdRes = await app.request('/pricing.md')
  assert.equal(mdRes.status, 200)
  const md = await mdRes.text()
  assert.ok(md.includes('No markup: each call draws down the metered provider rate.'))
  assert.ok(!/sponsored placement/i.test(md))
})

// ── Item 4: MoonPay link ────────────────────────────────────────────────────

test('MoonPay link: /connect, /connect.md, /agents.md, and /llms.txt contain https://buy.moonpay.com and third-party notice', async () => {
  process.env.SHIPYARD_API_KEYS = 'sk-trust-test'
  const { default: app } = await import('../app.ts')

  for (const path of ['/connect', '/connect.md', '/agents.md', '/llms.txt']) {
    const res = await app.request(path)
    assert.equal(res.status, 200, `${path} returned 200`)
    const text = await res.text()
    assert.ok(text.includes('https://buy.moonpay.com'), `${path} includes https://buy.moonpay.com`)
    assert.match(text, /third[- ]party/i, `${path} states MoonPay is a third party`)
  }
})

// ── Item 5: Enrich GET /v1/models ───────────────────────────────────────────

test('GET /v1/models: OpenAI SDK models.list() works unmodified and every row carries x_shipyard', async () => {
  const candidates = [
    candidate('hopscotch', staticProvider('ok'), HOPSCOTCH_MODELS),
    candidate('anthropic', staticProvider('ok'), DIRECT_ANTHROPIC_MODELS),
    candidate('openai', staticProvider('ok'), DIRECT_OPENAI_MODELS),
  ]
  const gw = createGatewayApp({
    candidates,
    apiKeys: ['sk-models-test'],
    autoTier: true,
  })

  // Official OpenAI SDK against the Hono app via custom fetch
  const client = new OpenAI({
    baseURL: 'http://shipyard.local/v1',
    apiKey: 'sk-models-test',
    fetch: (input, init) => Promise.resolve(gw.request(input.toString(), init)),
  })
  const page = await client.models.list()
  assert.equal(page.object, 'list')
  assert.ok(page.data.length > 0)
  for (const item of page.data) {
    assert.equal(item.object, 'model')
    assert.equal(typeof item.id, 'string')
    assert.equal(typeof item.created, 'number')
    assert.equal(typeof item.owned_by, 'string')
  }

  // Public (unauthenticated) and authenticated views expose the exact same routable set
  const pubRes = await gw.request('/v1/models')
  const authedRes = await gw.request('/v1/models', {
    headers: { authorization: 'Bearer sk-models-test' },
  })
  assert.equal(pubRes.status, 200)
  assert.equal(authedRes.status, 200)
  const pubJson = (await pubRes.json()) as {
    object: string
    data: Array<{
      id: string
      object: string
      created: number
      owned_by: string
      x_shipyard: {
        route: string
        input_per_mtok: number | null
        output_per_mtok: number | null
        cache_read_per_mtok: number | null
        context_window: number | null
        tier: string
        tools: boolean
        reasoning: boolean
        source_url: string | null
        checked_at: string | null
      }
    }>
  }
  const authedJson = (await authedRes.json()) as typeof pubJson
  assert.deepEqual(
    pubJson.data.map((d) => d.id),
    authedJson.data.map((d) => d.id),
    'public and authenticated /v1/models expose identical model ids',
  )

  // Every row has complete x_shipyard metadata from the catalog
  for (const m of pubJson.data) {
    assert.ok(m.x_shipyard, `${m.id} carries x_shipyard`)
    assert.equal(typeof m.x_shipyard.tools, 'boolean')
    assert.equal(typeof m.x_shipyard.reasoning, 'boolean')
    assert.match(m.x_shipyard.source_url ?? '', /^https:\/\//, `${m.id} has source_url`)
    assert.match(m.x_shipyard.checked_at ?? '', /^\d{4}-\d{2}-\d{2}$/, `${m.id} has checked_at`)
    if (m.id !== 'auto') {
      assert.equal(typeof m.x_shipyard.input_per_mtok, 'number', `${m.id} input price`)
      assert.equal(typeof m.x_shipyard.output_per_mtok, 'number', `${m.id} output price`)
      assert.equal(typeof m.x_shipyard.context_window, 'number', `${m.id} context window`)
    }
  }

  // Every routable id is listed, and every listed chat id is routable
  const listedIds = new Set(pubJson.data.map((d) => d.id))
  const routableCandidateIds = new Set<string>(['auto'])
  for (const cand of candidates) {
    for (const m of cand.models ?? []) routableCandidateIds.add(m.model)
  }
  assert.deepEqual(listedIds, routableCandidateIds, 'every routable id is listed and vice versa')

  for (const id of listedIds) {
    const routeRes = await gw.request('/v1/route', {
      method: 'POST',
      headers: {
        authorization: 'Bearer sk-models-test',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: id,
        messages: [{ role: 'user', content: 'ping' }],
      }),
    })
    assert.equal(routeRes.status, 200, `listed id '${id}' is routable via /v1/route`)
  }
})

// ── Item 10: Non-retryable content_policy_blocked behavior ──────────────────

test('content_policy_blocked: 4xx policy/safety refusal returns structured code and never fails over to a second provider', async () => {
  let primaryCalls = 0
  let backupCalls = 0

  const refusingProvider: LLMProvider = {
    async chat() {
      primaryCalls++
      const err = new Error('Output blocked by content filtering policy')
      ;(err as Error & { status?: number; code?: string }).status = 400
      ;(err as Error & { status?: number; code?: string }).code = 'content_filter'
      throw err
    },
  }
  const backupProvider: LLMProvider = {
    async chat() {
      backupCalls++
      return { content: 'should never be called', toolCalls: [], stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 5 } }
    },
  }

  const gw = createGatewayApp({
    candidates: [
      candidate('primary', refusingProvider, DIRECT_OPENAI_MODELS),
      candidate('backup', backupProvider, DIRECT_ANTHROPIC_MODELS),
    ],
    apiKeys: ['test-key-1'],
    autoTier: true,
  })

  const res = await gw.request('/v1/chat/completions', {
    method: 'POST',
    headers: { authorization: 'Bearer test-key-1', 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'test block' }] }),
  })
  assert.equal(res.status, 400)
  const body = (await res.json()) as { error: { code: string; type: string } }
  assert.equal(body.error.code, 'content_policy_blocked')
  assert.equal(primaryCalls, 1)
  assert.equal(backupCalls, 0, 'gateway must NEVER fail over across providers on content_policy_blocked')
})
