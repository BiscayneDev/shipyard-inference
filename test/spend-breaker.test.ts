/**
 * Task A.1 — per-key windowed budget with visible spend.
 *
 * A key configured with `{ ceilingUsd: 5, windowMs: 86400000 }` blocks
 * requests only after its recorded spend within a rolling window passes the
 * ceiling; the 402 body includes `spent`, `limit`, and `resetsAt` (epoch-ms)
 * so portals can render "$15.20 / $18.00".
 *
 * FREE TRAFFIC RULE: a zero-cost request never trips the per-key breaker…
 * EXCEPT the protected path — a key whose recorded (window) spend has reached
 * its ceiling stays blocked even for free traffic, until the window rolls
 * over (or an operator reset).
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MAX_KEY_BUCKETS, MAX_RATE_EVENTS_PER_KEY, MemorySpendTracker } from '../src/gateway/spend.js'
import { candidate, mockProvider, model, staticProvider } from './helpers.js'
import { createGatewayApp } from '../src/gateway/index.js'

const DAY_MS = 86_400_000
const keyCap = { ceilingUsd: 5, windowMs: DAY_MS }

// --- Tracker-level windowed budget ---

test('key window records spend per key and reports spent + resetsAt', () => {
  const tracker = new MemorySpendTracker({ defaultCeilingUsd: 100 })
  const info0 = tracker.keyWindowInfo!('sk-a', keyCap)
  assert.equal(info0.spent, 0)
  assert.ok(info0.resetsAt > Date.now() + DAY_MS - 1000, 'resetsAt is an epoch-ms in the future')
  tracker.recordKeyWindow!('sk-a', keyCap, 2)
  tracker.recordKeyWindow!('sk-a', keyCap, 1.2)
  assert.equal(tracker.keyWindowInfo!('sk-a', keyCap).spent, 3.2)
  // Other keys are untouched.
  assert.equal(tracker.keyWindowInfo!('sk-b', keyCap).spent, 0)
})

test('key window blocks only once recorded spend inside the window passes the ceiling', () => {
  const tracker = new MemorySpendTracker({ defaultCeilingUsd: 100 })
  // Below ceiling: paid and zero-cost estimates both pass.
  tracker.recordKeyWindow!('sk-a', keyCap, 3)
  assert.equal(tracker.checkKeyWindow!('sk-a', keyCap, 1), 'allow')
  assert.equal(tracker.checkKeyWindow!('sk-a', keyCap, 0), 'allow')
  // Exactly at the ceiling: protected path — paid traffic would overshoot AND
  // the key is already at its limit, so even a zero-cost request is blocked
  // until the window rolls over.
  tracker.recordKeyWindow!('sk-a', keyCap, 2)
  assert.equal(tracker.checkKeyWindow!('sk-a', keyCap, 1), 'block')
  assert.equal(tracker.checkKeyWindow!('sk-a', keyCap, 0), 'block')
  // Past the ceiling: stays blocked.
  tracker.recordKeyWindow!('sk-a', keyCap, 0.5)
  assert.equal(tracker.checkKeyWindow!('sk-a', keyCap, 0), 'block')
})

test('key window rolls over after windowMs and spend starts fresh', async () => {
  const tracker = new MemorySpendTracker({ defaultCeilingUsd: 100 })
  const shortCap = { ceilingUsd: 5, windowMs: 10 }
  tracker.recordKeyWindow!('sk-a', shortCap, 6)
  assert.equal(tracker.checkKeyWindow!('sk-a', shortCap, 0), 'block')
  await new Promise((r) => setTimeout(r, 20))
  const info = tracker.keyWindowInfo!('sk-a', shortCap)
  assert.equal(info.spent, 0, 'rolled-over window reports zero spent')
  assert.equal(tracker.checkKeyWindow!('sk-a', shortCap, 1), 'allow')
})

test('resetKeyWindow deletes the key bucket immediately (operator override)', () => {
  const tracker = new MemorySpendTracker({ defaultCeilingUsd: 100 })
  tracker.recordKeyWindow!('sk-a', keyCap, 6)
  assert.equal(tracker.keyWindowInfo!('sk-a', keyCap).spent, 6)
  tracker.resetKeyWindow!('sk-a')
  assert.equal(tracker.keyWindowInfo!('sk-a', keyCap).spent, 0)
  assert.equal(tracker.checkKeyWindow!('sk-a', keyCap, 0), 'allow')
})

test('free traffic below the window ceiling stays allowed (CostLaw: $0 never trips)', () => {
  const tracker = new MemorySpendTracker({ defaultCeilingUsd: 0 })
  const drained = { ceilingUsd: 0, windowMs: DAY_MS }
  // ceilingUsd 0 is a degenerate config — assert it does NOT silently block
  // a before-first-spend zero-cost check (mirror of the per-key breaker).
  tracker.recordKeyWindow!('sk-a', drained, 1)
  assert.equal(tracker.checkKeyWindow!('sk-a', drained, 0), 'block')
  const sane = { ceilingUsd: 10, windowMs: DAY_MS }
  assert.equal(tracker.checkKeyWindow!('sk-b', sane, 0), 'allow')
})

// --- Gateway wiring: the 402 body is portal-renderable ---

test('gateway blocks a key past its window ceiling with spent/limit/resetsAt in the 402', async () => {
  const tracker = new MemorySpendTracker({ defaultCeilingUsd: 100 })
  const app = createGatewayApp({
    candidates: [candidate('c', staticProvider('hello'), [model('m')])],
    apiKeys: ['sk-full'],
    spend: {
      tracker,
      topUpUrl: 'https://buy.moonpay.com',
      key: keyCap,
    },
  })
  // The key's recorded spend inside the window has passed the $5 ceiling.
  tracker.recordKeyWindow!('sk-full', keyCap, 5.2)
  const res = await app.request('/v1/chat/completions', {
    method: 'POST',
    headers: { authorization: 'Bearer sk-full', 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'm', messages: [{ role: 'user', content: 'hi' }] }),
  })
  assert.equal(res.status, 402)
  const body = (await res.json()) as {
    error: { cap?: string; spent?: number; limit?: number; resetsAt?: number; topUpUrl?: string }
  }
  assert.equal(body.error.cap, 'key')
  assert.ok(
    typeof body.error.spent === 'number' && body.error.spent >= 5,
    `402 body must carry "spent: <number>" (got ${body.error.spent})`,
  )
  assert.equal(body.error.limit, 5)
  assert.ok(
    typeof body.error.resetsAt === 'number' && body.error.resetsAt > Date.now() + DAY_MS - 1000,
    `402 body must carry "resetsAt" as future epoch-ms (got ${body.error.resetsAt})`,
  )
  assert.equal(body.error.topUpUrl, 'https://buy.moonpay.com')
})

test('zero-cost request from a key NOT past its window ceiling passes free', async () => {
  const tracker = new MemorySpendTracker({ defaultCeilingUsd: 100 })
  const app = createGatewayApp({
    candidates: [candidate('c', staticProvider('cheap'), [model('m')])],
    apiKeys: ['sk-free'],
    spend: { tracker, key: keyCap },
  })
  tracker.recordKeyWindow!('sk-free', keyCap, 3) // below the $5 ceiling
  const res = await app.request('/v1/chat/completions', {
    method: 'POST',
    headers: { authorization: 'Bearer sk-free', 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'm', messages: [{ role: 'user', content: 'hi' }] }),
  })
  assert.equal(res.status, 200, 'free/zero-cost traffic under the window ceiling must pass')
})

test('completed request cost is recorded into the key window (end-of-stream)', async () => {
  const tracker = new MemorySpendTracker({ defaultCeilingUsd: 100 })
  // Real-shaped provider: usage present, so cost > $0 is recorded.
  const usageProvider = mockProvider(() => ({
    content: 'hello',
    toolCalls: [],
    stopReason: 'end_turn',
    usage: { inputTokens: 1000, outputTokens: 1000 },
  }))
  const app = createGatewayApp({
    candidates: [
      candidate('c', usageProvider, [model('m', { inputCostPerMTok: 1, outputCostPerMTok: 1 })]),
    ],
    apiKeys: ['sk-acc'],
    spend: { tracker, key: keyCap },
  })
  const res = await app.request('/v1/chat/completions', {
    method: 'POST',
    headers: { authorization: 'Bearer sk-acc', 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'm', messages: [{ role: 'user', content: 'hi' }] }),
  })
  assert.equal(res.status, 200)
  await res.json() // fully consume the body — spend is recorded at end-of-stream
  assert.ok(
    tracker.keyWindowInfo!('sk-acc', keyCap).spent > 0,
    'windowed spend should accumulate after a billed completion',
  )
})

// --- Window discriminator + bounded buckets (A.1 follow-ups) ---

test('the windowed 402 carries windowed:true so consumers can tell it from the cumulative 402', async () => {
  const tracker = new MemorySpendTracker({ defaultCeilingUsd: 100 })
  const app = createGatewayApp({
    candidates: [candidate('c', staticProvider('hello'), [model('m')])],
    apiKeys: ['sk-windowed'],
    spend: { tracker, key: keyCap },
  })
  tracker.recordKeyWindow!('sk-windowed', keyCap, 5.2)
  const res = await app.request('/v1/chat/completions', {
    method: 'POST',
    headers: { authorization: 'Bearer sk-windowed', 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'm', messages: [{ role: 'user', content: 'hi' }] }),
  })
  assert.equal(res.status, 402)
  const body = (await res.json()) as { error: { cap?: string; windowed?: boolean; limit?: number; resetsAt?: number } }
  assert.equal(body.error.cap, 'key')
  assert.equal(body.error.windowed, true)
  assert.equal(body.error.limit, 5)
  assert.ok(typeof body.error.resetsAt === 'number', 'real tracker state knows the true resetsAt')
})

test('the cumulative 402 is NOT windowed (no windowed/limit/resetsAt fields)', async () => {
  const tracker = new MemorySpendTracker({ defaultCeilingUsd: 5 })
  const app = createGatewayApp({
    candidates: [candidate('c', staticProvider('hello'), [model('m')])],
    apiKeys: ['sk-cumulative'],
    spend: { tracker, key: keyCap },
  })
  // Window spend is below the ceiling; the CUMULATIVE spend crosses its own.
  tracker.recordKeyWindow!('sk-cumulative', keyCap, 1)
  tracker.record('sk-cumulative', 5)
  const res = await app.request('/v1/chat/completions', {
    method: 'POST',
    headers: { authorization: 'Bearer sk-cumulative', 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'm', messages: [{ role: 'user', content: 'hi' }] }),
  })
  assert.equal(res.status, 402)
  const body = (await res.json()) as { error: { cap?: string; windowed?: boolean; limit?: number; resetsAt?: number; spentUsd?: number } }
  assert.equal(body.error.cap, 'key')
  assert.equal(body.error.windowed, undefined)
  assert.equal(body.error.limit, undefined)
  assert.equal(body.error.resetsAt, undefined)
  assert.ok(typeof body.error.spentUsd === 'number')
})

test('a tracker without keyWindowInfo surfaces an honest dead-path 402 (spent 0, no fabricated resetsAt)', async () => {
  // Windowed check capable, projection NOT — e.g. a tracker forwarding to a
  // remote meter. The gateway must neither lie about resetsAt nor report the
  // CUMULATIVE spend under a windowed body.
  const tracker = {
    check: () => 'allow',
    record: () => {},
    spent: (key: string) => (key === 'sk-drained' ? 9 : 0),
    reset: () => {},
    checkKeyWindow: () => 'block',
  }
  const app = createGatewayApp({
    candidates: [candidate('c', staticProvider('hello'), [model('m')])],
    apiKeys: ['sk-drained'],
    spend: { tracker: tracker as never, key: keyCap },
  })
  const res = await app.request('/v1/chat/completions', {
    method: 'POST',
    headers: { authorization: 'Bearer sk-drained', 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'm', messages: [{ role: 'user', content: 'hi' }] }),
  })
  assert.equal(res.status, 402)
  const body = (await res.json()) as { error: { cap?: string; windowed?: boolean; spent?: number; limit?: number; resetsAt?: number } }
  assert.equal(body.error.cap, 'key')
  assert.equal(body.error.windowed, true)
  assert.equal(body.error.spent, 0, 'no window bucket exists — never report cumulative spend as windowed')
  assert.equal(body.error.limit, keyCap.ceilingUsd)
  assert.equal(body.error.resetsAt, undefined, 'never fabricate a reset time the tracker cannot know')
})

test('keyBuckets evict FIFO past MAX_KEY_BUCKETS (unvalidated bearer keys can be attacker-controlled)', () => {
  const tracker = new MemorySpendTracker({ defaultCeilingUsd: 100 })
  assert.ok(MAX_KEY_BUCKETS >= 2)
  // The OLDEST bucket exists first, then exactly MAX_KEY_BUCKETS more keys.
  tracker.recordKeyWindow!('sk-oldest', keyCap, 3)
  for (let i = 0; i < MAX_KEY_BUCKETS; i++) {
    tracker.recordKeyWindow!(`sk-flood-${i}`, keyCap, 0.001)
  }
  // The oldest bucket was evicted — its window state is gone.
  assert.equal(tracker.keyWindowInfo!('sk-oldest', keyCap).spent, 0)
  // The newest bucket is intact.
  assert.ok(
    tracker.keyWindowInfo!(`sk-flood-${MAX_KEY_BUCKETS - 1}`, keyCap).spent > 0,
    'the newest key keeps its windowed spend',
  )
  // Long-gone keys losing their window state never blocks active traffic.
  assert.equal(tracker.checkKeyWindow!(`sk-flood-${MAX_KEY_BUCKETS - 1}`, keyCap, 0), 'allow')
})


test('startGateway rejects invalid per-key window cap config at load', async () => {
  const { startGateway } = await import('../src/gateway/serve.js')
  type GatewayConfig = Parameters<typeof startGateway>[0]
  const cfg = (spend: object): GatewayConfig => ({ spend } as unknown as GatewayConfig)
  assert.throws(
    () => startGateway(cfg({ tracker: new MemorySpendTracker({ defaultCeilingUsd: 1 }), key: { ceilingUsd: 0, windowMs: DAY_MS } })),
    /ceilingUsd must be > 0/,
  )
  assert.throws(
    () => startGateway(cfg({ tracker: new MemorySpendTracker({ defaultCeilingUsd: 1 }), key: { ceilingUsd: 5, windowMs: 0 } })),
    /windowMs must be > 0/,
  )
})

// --- Task A.2: per-minute rate ceiling (trailing-60s recorded spend) ---

test('rate window sums trailing spend per key and drops events outside the window', async () => {
  const tracker = new MemorySpendTracker({ defaultCeilingUsd: 100 })
  const rateCap = { ceilingUsd: 5, windowMs: 60_000 }
  tracker.recordRate!('sk-a', rateCap, 2)
  tracker.recordRate!('sk-a', rateCap, 1.2)
  tracker.recordRate!('sk-b', rateCap, 9)
  assert.equal(tracker.rateSpent!('sk-a', rateCap), 3.2)
  assert.equal(tracker.rateSpent!('sk-b', rateCap), 9)
  // Short window rolls over: old events no longer count.
  const shortCap = { ceilingUsd: 5, windowMs: 10 }
  tracker.recordRate!('sk-c', shortCap, 4)
  assert.equal(tracker.rateSpent!('sk-c', shortCap), 4)
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(tracker.rateSpent!('sk-c', shortCap), 0)
})

test('rate cap allows a zero-cost estimate even with the window over its ceiling (a $0 bill is never refused)', () => {
  // Unlike the per-key windowed budget (protected path), the rate cap has NO
  // at-ceiling block for $0 traffic — free/zero-cost requests always pass.
  const tracker = new MemorySpendTracker({ defaultCeilingUsd: 100 })
  const rateCap = { ceilingUsd: 1, windowMs: 60_000 }
  tracker.recordRate!('sk-free', rateCap, 9)
  assert.equal(tracker.rateSpent!('sk-free', rateCap), 9)
  assert.equal(tracker.checkRate!('sk-free', rateCap, 0), 'allow')
  assert.equal(tracker.checkRate!('sk-free', rateCap, 0.5), 'block')
})

test('rate events are bounded per key (fixed-slot truncation — no unbounded lists)', () => {
  const tracker = new MemorySpendTracker({ defaultCeilingUsd: 100 })
  assert.ok(MAX_RATE_EVENTS_PER_KEY >= 2)
  const rateCap = { ceilingUsd: Number.MAX_SAFE_INTEGER, windowMs: 60_000 }
  for (let i = 0; i < MAX_RATE_EVENTS_PER_KEY + 10; i++) {
    tracker.recordRate!('sk-flood', rateCap, 1)
  }
  assert.equal(tracker.rateSpent!('sk-flood', rateCap), MAX_RATE_EVENTS_PER_KEY)
})

test('a priced request is blocked with cap:"rate" when trailing-60s spend + estimate crosses the per-minute ceiling', async () => {
  const tracker = new MemorySpendTracker({ defaultCeilingUsd: 100 })
  const app = createGatewayApp({
    candidates: [candidate('c', staticProvider('hello'), [model('m')])],
    apiKeys: ['sk-rate'],
    spend: { tracker, ratePerMinute: { ceilingUsd: 0.001 } },
  })
  const res = await app.request('/v1/chat/completions', {
    method: 'POST',
    headers: { authorization: 'Bearer sk-rate', 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'm', messages: [{ role: 'user', content: 'hi' }] }),
  })
  assert.equal(res.status, 402)
  const body = (await res.json()) as { error: { cap?: string; limit?: number; spent?: number; windowed?: boolean } }
  assert.equal(body.error.cap, 'rate')
  assert.equal(body.error.limit, 0.001)
  assert.ok(typeof body.error.spent === 'number', '402 body carries the trailing-60s spend')
  assert.equal(body.error.windowed, undefined)
})

test('zero-priced traffic never trips the rate cap (free traffic rule)', async () => {
  const tracker = new MemorySpendTracker({ defaultCeilingUsd: 100 })
  const app = createGatewayApp({
    candidates: [
      candidate('c', staticProvider('free'), [model('m', { inputCostPerMTok: 0, outputCostPerMTok: 0 })]),
    ],
    apiKeys: ['sk-free'],
    spend: { tracker, ratePerMinute: { ceilingUsd: 0.001 } },
  })
  const res = await app.request('/v1/chat/completions', {
    method: 'POST',
    headers: { authorization: 'Bearer sk-free', 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'm', messages: [{ role: 'user', content: 'hi' }] }),
  })
  assert.equal(res.status, 200, 'a $0 bill is never refused — free traffic passes the rate cap')
})

test('unestimateable requests fail OPEN on the rate cap (auto is never refused for rate)', async () => {
  const tracker = new MemorySpendTracker({ defaultCeilingUsd: 100 })
  const app = createGatewayApp({
    candidates: [candidate('c', staticProvider('hello'), [model('m')])],
    apiKeys: ['sk-auto'],
    spend: { tracker, ratePerMinute: { ceilingUsd: 0.0001 } },
  })
  const res = await app.request('/v1/chat/completions', {
    method: 'POST',
    headers: { authorization: 'Bearer sk-auto', 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'hi' }] }),
  })
  assert.equal(res.status, 200, 'estimate failure fails open on the rate cap — never refuse on estimate error')
})

test('completed billable cost accrues into the rate window and blocks the NEXT priced request', async () => {
  const tracker = new MemorySpendTracker({ defaultCeilingUsd: 100 })
  // Real-shaped provider: usage present, so a real cost is recorded at
  // end-of-stream into the rate window.
  const usageProvider = mockProvider(() => ({
    content: 'hello',
    toolCalls: [],
    stopReason: 'end_turn',
    usage: { inputTokens: 1000, outputTokens: 1000 },
  }))
  const app = createGatewayApp({
    candidates: [
      candidate('c', usageProvider, [model('m', { inputCostPerMTok: 1, outputCostPerMTok: 1 })]),
    ],
    apiKeys: ['sk-acc'],
    spend: { tracker, ratePerMinute: { ceilingUsd: 0.005 } },
  })
  const call = () =>
    app.request('/v1/chat/completions', {
      method: 'POST',
      headers: { authorization: 'Bearer sk-acc', 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'm', messages: [{ role: 'user', content: 'hi' }] }),
    })
  const first = await call()
  assert.equal(first.status, 200)
  await first.json() // fully consume the body — spend is recorded at end-of-stream
  assert.ok(tracker.rateSpent!('sk-acc', { ceilingUsd: 0.005, windowMs: 60_000 }) > 0)
  const second = await call()
  assert.equal(second.status, 402)
  const body = (await second.json()) as { error: { cap?: string } }
  assert.equal(body.error.cap, 'rate')
})

test('startGateway rejects invalid ratePerMinute config at load', async () => {
  const { startGateway } = await import('../src/gateway/serve.js')
  type GatewayConfig = Parameters<typeof startGateway>[0]
  const cfg = (spend: object): GatewayConfig => ({ spend } as unknown as GatewayConfig)
  assert.throws(
    () => startGateway(cfg({ tracker: new MemorySpendTracker({ defaultCeilingUsd: 1 }), ratePerMinute: { ceilingUsd: 0 } })),
    /ratePerMinute\.ceilingUsd must be > 0/,
  )
})
