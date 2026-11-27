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

export interface UsageRollup {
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

  const buckets = new Map<string, SurfaceAccumulator>()
  for (const event of events) {
    if (opts.userId !== undefined && event.userId !== opts.userId) continue
    const t = event.at
    if (typeof t !== 'number' || !Number.isFinite(t) || t <= prevStart || t > at) continue
    const surface = usageSurfaceLabel(event)
    const acc = buckets.get(surface) ?? emptyAccumulator()
    const { inputTokens, outputTokens } = tokensOf(event)
    const cost = event.actualCostUsd ?? 0
    if (t > curStart) {
      acc.requests += 1
      acc.inputTokens += inputTokens
      acc.outputTokens += outputTokens
      acc.costUsd += cost
    } else {
      acc.prevRequests += 1
      acc.prevCostUsd += cost
    }
    buckets.set(surface, acc)
  }

  const surfaces: UsageSurfaceRow[] = []
  for (const [surface, acc] of buckets) {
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
  return { windowMs, at, surfaces }
}
