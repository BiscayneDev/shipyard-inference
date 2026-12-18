import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildUsageRollup, type UsageRollupEvent } from '../src/router/usage-rollup.js'
import { TelemetryHub, createInProcessReporter } from '../src/operator/index.js'
import { Router, costOptimized, type LLMProvider } from '../src/index.js'
import { candidate, chatParams, model } from './helpers.js'

const DAY = 86_400_000
const NOW = 1_900_000_000_000

/** Seed helper — hub request-event shape (flat tokens + requestClass). */
const seedEvent = (over: Partial<UsageRollupEvent>): UsageRollupEvent => ({
  at: NOW - DAY / 2,
  inputTokens: 0,
  outputTokens: 0,
  latencyMs: 10,
  ...over,
})

test('per-surface totals + delta vs the previous window (+61% case)', () => {
  const w = 7 * DAY
  const rollup = buildUsageRollup(
    [
      // research: $3.22 in the current window vs $2.00 in the previous one → +61%
      seedEvent({ requestClass: 'research', inputTokens: 100, outputTokens: 10, actualCostUsd: 1.61 }),
      seedEvent({ requestClass: 'research', inputTokens: 100, outputTokens: 10, actualCostUsd: 1.61 }),
      seedEvent({
        at: NOW - w - DAY / 2,
        requestClass: 'research',
        inputTokens: 400,
        outputTokens: 40,
        actualCostUsd: 2.0,
      }),
      // chat: activity only in the current window → delta null
      seedEvent({ requestClass: 'chat', inputTokens: 10, outputTokens: 2, actualCostUsd: 0.5 }),
      // background: activity only in the previous window → −100%
      seedEvent({ at: NOW - w - DAY / 2, requestClass: 'background', actualCostUsd: 0.25 }),
    ],
    { windowMs: w, at: NOW },
  )

  assert.equal(rollup.windowMs, w)
  assert.equal(rollup.surfaces.length, 3)

  const research = rollup.surfaces.find((s) => s.surface === 'research')
  assert.ok(research)
  assert.equal(research.surface, 'research')
  assert.equal(research.requests, 2)
  assert.equal(research.inputTokens, 200)
  assert.equal(research.outputTokens, 20)
  assert.equal(research.spentUsd, 3.22)
  assert.equal(research.deltaPct, 61)
  assert.equal(research.direction, 'up')

  const chat = rollup.surfaces.find((s) => s.surface === 'chat')
  assert.ok(chat)
  assert.equal(chat.spentUsd, 0.5)
  assert.equal(chat.deltaPct, null)
  assert.equal(chat.direction, null)

  const background = rollup.surfaces.find((s) => s.surface === 'background')
  assert.ok(background)
  assert.equal(background.deltaPct, -100)
  assert.equal(background.direction, 'down')

  // Highest spend first — the card renders top-spend surfaces at the top.
  assert.equal(rollup.surfaces[0]!.surface, 'research')
})

test('events without a surface/task-class label fall back to "unknown"', () => {
  const rollup = buildUsageRollup(
    [seedEvent({ inputTokens: 5, outputTokens: 1, actualCostUsd: 0.1 })],
    { windowMs: DAY, at: NOW },
  )
  assert.deepEqual(rollup.surfaces.map((s) => s.surface), ['unknown'])
  assert.equal(rollup.surfaces[0]!.requests, 1)
})

test('an explicit surface label wins over the dinghy task class', () => {
  const rollup = buildUsageRollup(
    [seedEvent({ surface: 'agent', requestClass: 'chat', actualCostUsd: 0.2 })],
    { windowMs: DAY, at: NOW },
  )
  assert.deepEqual(rollup.surfaces.map((s) => s.surface), ['agent'])
})

test('userId scoping keeps the rollup per-account (projectId-scoped at the endpoint)', () => {
  const rollup = buildUsageRollup(
    [
      seedEvent({ requestClass: 'chat', userId: 'acct-1', actualCostUsd: 1 }),
      seedEvent({ requestClass: 'research', userId: 'acct-2', actualCostUsd: 5 }),
    ],
    { windowMs: DAY, at: NOW, userId: 'acct-1' },
  )
  assert.deepEqual(rollup.surfaces.map((s) => s.surface), ['chat'])
  assert.equal(rollup.surfaces[0]!.spentUsd, 1)
})

test('events outside the current AND previous windows are ignored', () => {
  const rollup = buildUsageRollup(
    [
      seedEvent({ at: NOW - 3 * DAY, requestClass: 'chat', actualCostUsd: 9 }),
      seedEvent({ at: NOW + 5, requestClass: 'chat', actualCostUsd: 9 }),
    ],
    { windowMs: DAY, at: NOW },
  )
  assert.equal(rollup.surfaces.length, 0)
})

test('window boundaries: event at `at` belongs to the CURRENT window (half-open (start, end])', () => {
  const rollup = buildUsageRollup(
    [seedEvent({ at: NOW, requestClass: 'chat', actualCostUsd: 1 })],
    { windowMs: DAY, at: NOW },
  )
  assert.deepEqual(rollup.surfaces.map((s) => s.surface), ['chat'])
  assert.equal(rollup.surfaces[0]!.requests, 1)
  assert.equal(rollup.surfaces[0]!.spentUsd, 1)
})

test('window boundaries: event at exactly at − windowMs falls in the PREVIOUS window', () => {
  const rollup = buildUsageRollup(
    [seedEvent({ at: NOW - DAY, requestClass: 'chat', actualCostUsd: 2 })],
    { windowMs: DAY, at: NOW },
  )
  const chat = rollup.surfaces.find((s) => s.surface === 'chat')!
  assert.ok(chat)
  // Previous window: rendered honestly as −100% (activity only before now).
  assert.equal(chat.requests, 0)
  assert.equal(chat.deltaPct, -100)
  assert.equal(chat.direction, 'down')
})

test('window boundaries: event at exactly at − 2·windowMs is excluded', () => {
  const rollup = buildUsageRollup(
    [seedEvent({ at: NOW - 2 * DAY, requestClass: 'chat', actualCostUsd: 4 })],
    { windowMs: DAY, at: NOW },
  )
  assert.equal(rollup.surfaces.length, 0)
})

test('windowMs guards against NaN/0/negative — one day minimum is never NaN-poisoned', () => {
  for (const bad of [Number.NaN, 0, -5]) {
    const rollup = buildUsageRollup(
      [seedEvent({ requestClass: 'chat', actualCostUsd: 1 })],
      { windowMs: bad, at: NOW },
    )
    assert.equal(rollup.windowMs, 1, `windowMs ${bad} must clamp to 1`)
    // With a 1ms window at NOW, the seeded event (NOW − DAY/2) is out of window.
    assert.equal(rollup.surfaces.length, 0)
  }
})

test(
  'end-to-end: an event recorded through the REAL recording path ' +
    '(Router → reporter → hub) shows up in the rollup',
  async () => {
    // Mock provider must return usage so cost recording has something to price.
    const provider: LLMProvider = {
      async chat() {
        return {
          content: 'ok',
          toolCalls: [],
          stopReason: 'end_turn' as const,
          usage: { inputTokens: 1_000, outputTokens: 500 },
        }
      },
    }

    const hub = new TelemetryHub()
    const reporter = createInProcessReporter(hub, 'test-deploy', { flushMs: 60_000 })
    const router = new Router({
      candidates: [candidate('cheap', provider, [model('cheap')])],
      strategy: costOptimized(),
      onEvent: reporter.onEvent,
    })

    // metadata.requestClass is what the gateway fills from the dinghy
    // `x-dinghy-task-class` header (taskHeaderHints) before routing.
    await router.chat(
      chatParams({ metadata: { userId: 'u1', requestClass: 'research' } as never }),
    )
    await reporter.flush()

    const rollup = hub.usageRollup(DAY, { userId: 'u1' })
    const research = rollup.surfaces.find((s) => s.surface === 'research')
    assert.ok(research, 'expected a research surface row from the real event stream')
    assert.equal(research.requests, 1)
    assert.equal(research.inputTokens, 1_000)
    assert.equal(research.outputTokens, 500)
    assert.ok(research.spentUsd > 0, 'cost recorded through the real path must be priced')
    // No previous-window activity through this fresh hub → no delta claim.
    assert.equal(research.deltaPct, null)

    // Another account sees nothing of u1's traffic.
    const other = hub.usageRollup(DAY, { userId: 'u2' })
    assert.equal(other.surfaces.length, 0)
  },
)

test('chart, model and cost totals cover the same project and rolling period as task rows', () => {
  const at = NOW
  const rollup = buildUsageRollup([
    { userId: 'other', at, model: 'private', actualCostUsd: 90 },
    { at, model: 'anonymous' },
    { userId: 'a', at: at + 1, model: 'future' },
    { userId: 'a', at: at - DAY, model: 'previous', actualCostUsd: 1 },
    { userId: 'a', at: at - DAY + DAY / 24, model: 'x', inputTokens: 4, actualCostUsd: .1 },
    { userId: 'a', at, model: 'x', usage: { inputTokens: 1, outputTokens: 2 }, actualCostUsd: .2, baselineCostUsd: .6, savedUsd: .4 },
    { userId: 'a', at, outputTokens: 2 },
  ], { userId: 'a', at, windowMs: DAY })
  assert.deepEqual(rollup.totals, { requests: 3, tokens: 9, spentUsd: .3, baselineUsd: .6, savedUsd: .4 })
  assert.deepEqual(rollup.models, [
    { model: 'x', requests: 2, tokens: 7, spentUsd: .3 },
    { model: 'unknown', requests: 1, tokens: 2, spentUsd: 0 },
  ])
  assert.equal(rollup.buckets.length, 24)
  assert.deepEqual(rollup.buckets[0], { at: at - DAY, requests: 1, tokens: 4, spentUsd: .1 })
  assert.deepEqual(rollup.buckets[23], { at: at - DAY / 24, requests: 2, tokens: 5, spentUsd: .2 })
  assert.equal(rollup.surfaces[0].deltaPct, -70)
})

test('empty charts preserve zero days and bound long windows', () => {
  for (const days of [7, 30, 366, 10_000]) {
    const { buckets } = buildUsageRollup([], { windowMs: DAY * days })
    assert.equal(buckets.length, Math.min(366, days))
    assert.ok(buckets.every(b => !b.requests && !b.tokens && !b.spentUsd))
  }
})
