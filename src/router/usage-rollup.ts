// Per-surface usage rollups — the "agent $148 · ±61%" data behind
// `GET /api/me/usage`. Deliberately pure: it consumes completed-request events
// from wherever they live (hub ring, recorder, a stored replay) and answers
// windowed totals plus a delta against the equal-length previous window.
//
// Surfaces are bucketed by the caller-declared task class the gateway already
// ingests from Dinghy's `x-dinghy-task-class` header (chat/lookup/research/
// synthesize/create/background) and lands on the request_completed event as
// `requestClass`. An explicit `surface` label (when a client sends one) takes
// precedence; events with neither bucket to `'unknown'`.
import type { UsageInfo } from '../types.js'

/** Minimal event shape the rollup consumes — compatible with both producers. */
export interface UsageRollupEvent {
  /** Unix-ms the request completed. */
  at: number
  /** Explicit caller surface label. Wins over `requestClass` when both exist. */
  surface?: string
  /** Dinghy task class (`x-dinghy-task-class`) — the gateway's surface label. */
  requestClass?: string
  /** Opaque end-user/project id, for per-account scoping. */
  userId?: string
  /** Flat token totals (hub request-event shape). */
  inputTokens?: number
  outputTokens?: number
  /** Nested token totals (router `UsageRecord` shape); one of the two is enough. */
  usage?: Partial<UsageInfo> | undefined
  /** Real provider cost of the request, when priced. */
  actualCostUsd?: number
  model?: string
  baselineCostUsd?: number
  savedUsd?: number
}

export interface UsageSurfaceRow {
  /** Surface label: task class, explicit surface, or `'unknown'`. */
  surface: string
  requests: number
  inputTokens: number
  outputTokens: number
  /** Spend in the current window, rounded to 6dp like the rest of /api/me. */
  spentUsd: number
  /** Pct change vs the equal-length previous window (+61 = +61%).
   *  `null` when the previous window had no spend for the surface (no honest
   *  baseline to compare against — never an invented percent). */
  deltaPct: number | null
  /** `'up' | 'down'` for the card arrow; `'flat'` at exactly 0; null without a baseline. */
  direction: 'up' | 'down' | 'flat' | null
}

interface UsageCounts {
  requests: number
  tokens: number
  spentUsd: number
}

const counts = (): UsageCounts => ({ requests: 0, tokens: 0, spentUsd: 0 })

export interface UsageRollup {
  /** Recorded provider costs include BYO traffic, not just billed calls. */
  totals: UsageCounts & { baselineUsd: number; savedUsd: number }
  models: (UsageCounts & { model: string })[]
  /** Rolling intervals (start, end], labelled by their start in unix-ms. */
  buckets: (UsageCounts & { at: number })[]
  /** Length of the (queried and comparison) window, ms. */
  windowMs: number
  /** Wall-clock the rollup was computed at (unix-ms). */
  at: number
  /** Per-surface rows, highest spend first. */
  surfaces: UsageSurfaceRow[]
}

/** Cents-grade rounding shared with the /api/me projections. */
const r6 = (n: number): number => Math.round((n + Number.EPSILON) * 1e6) / 1e6

/** The surface label for one event, or `'unknown'` when the client sent none. */
export function usageSurfaceLabel(event: UsageRollupEvent): string {
  const label = (event.surface ?? event.requestClass ?? '').trim().toLowerCase()
  return label || 'unknown'
}

function tokensOf(event: UsageRollupEvent): { inputTokens: number; outputTokens: number } {
  return {
    inputTokens: event.usage?.inputTokens ?? event.inputTokens ?? 0,
    outputTokens: event.usage?.outputTokens ?? event.outputTokens ?? 0,
  }
}

/** One bucket of accumulation across both windows. */
interface SurfaceAccumulator {
  requests: number
  inputTokens: number
  outputTokens: number
  costUsd: number
  prevRequests: number
  prevCostUsd: number
}

const emptyAccumulator = (): SurfaceAccumulator => ({
  requests: 0,
  inputTokens: 0,
  outputTokens: 0,
  costUsd: 0,
  prevRequests: 0,
  prevCostUsd: 0,
})

/**
 * Rollup over one window plus an equal-length previous window:
 *   current  = (at − windowMs, at]
 *   previous = (at − 2·windowMs, at − windowMs]
 *
 * Events outside both windows are ignored. Scoping to one account is done here
 * so callers never re-filter, and cheap surfaces whose only activity is in the
 * previous window still render (showing the −100% honestly).
 */
export function buildUsageRollup(
  events: readonly UsageRollupEvent[],
  opts: { windowMs: number; at?: number; userId?: string },
): UsageRollup {
  const at = opts.at ?? Date.now()
  // Guard non-finite windowMs (NaN poisons `at - windowMs` and every boundary
  // comparison) alongside the >=1ms clamp.
  const windowMs = Number.isFinite(opts.windowMs) ? Math.max(1, opts.windowMs) : 1
  const curStart = at - windowMs
  const prevStart = at - 2 * windowMs

  // Hourly for 24h, daily for 7d/30d. Bound allocations for arbitrary API windows.
  const step = windowMs <= 86_400_000 ? 3_600_000 : Math.max(86_400_000, Math.ceil(windowMs / 366))
  const buckets = Array.from({ length: Math.ceil(windowMs / step) }, (_, i) => ({
    at: curStart + i * step, ...counts(),
  }))
  const totals = { ...counts(), baselineUsd: 0, savedUsd: 0 }
  const byModel = new Map<string, UsageCounts>()
  const bySurface = new Map<string, SurfaceAccumulator>()
  for (const event of events) {
    if (opts.userId !== undefined && event.userId !== opts.userId) continue
    const t = event.at
    if (typeof t !== 'number' || !Number.isFinite(t) || t <= prevStart || t > at) continue
    const surface = usageSurfaceLabel(event)
    const acc = bySurface.get(surface) ?? emptyAccumulator()
    const { inputTokens, outputTokens } = tokensOf(event)
    const cost = event.actualCostUsd ?? 0
    if (t > curStart) {
      const model = typeof event.model === 'string' && event.model.trim() || 'unknown'
      const row = byModel.get(model) ?? counts()
      byModel.set(model, row)
      const bucket = buckets[Math.ceil((t - curStart) / step) - 1]
      for (const group of [totals, row, bucket]) {
        group.requests++
        group.tokens += inputTokens + outputTokens
        group.spentUsd += cost
      }
      totals.baselineUsd += event.baselineCostUsd ?? 0
      totals.savedUsd += event.savedUsd ?? 0
      acc.requests += 1
      acc.inputTokens += inputTokens
      acc.outputTokens += outputTokens
      acc.costUsd += cost
    } else {
      acc.prevRequests += 1
      acc.prevCostUsd += cost
    }
    bySurface.set(surface, acc)
  }

  const surfaces: UsageSurfaceRow[] = []
  for (const [surface, acc] of bySurface) {
    if (acc.requests === 0 && acc.prevRequests === 0) continue
    const deltaPct =
      acc.prevCostUsd > 0 ? Math.round(((acc.costUsd - acc.prevCostUsd) / acc.prevCostUsd) * 100) : null
    const direction =
      deltaPct === null ? null : deltaPct > 0 ? 'up' : deltaPct < 0 ? 'down' : 'flat'
    surfaces.push({
      surface,
      requests: acc.requests,
      inputTokens: acc.inputTokens,
      outputTokens: acc.outputTokens,
      spentUsd: r6(acc.costUsd),
      deltaPct,
      direction,
    })
  }
  surfaces.sort(
    (a, b) =>
      b.spentUsd - a.spentUsd ||
      b.requests - a.requests ||
      a.surface.localeCompare(b.surface),
  )
  const models = Array.from(byModel, ([model, row]) => ({ model, ...row }))
    .sort((a, b) => b.requests - a.requests || b.spentUsd - a.spentUsd || a.model.localeCompare(b.model))
  for (const group of [totals, ...models, ...buckets]) group.spentUsd = r6(group.spentUsd)
  totals.baselineUsd = r6(totals.baselineUsd)
  totals.savedUsd = r6(totals.savedUsd)
  return { windowMs, at, surfaces, totals, models, buckets }
}
