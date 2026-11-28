/**
 * Opt-in session pinning (`x-shipyard-session` header or `shipyard.session`
 * body flag) — Item 7 of the trust build plan.
 *
 * Unlike `ConversationAnchorStore` (which is keyed on the API key, applies no
 * tier hysteresis, and ignores prompt-cache economics), `SessionPinStore` is:
 *  - Strictly OPT-IN per session id (`x-shipyard-session: <id>` or
 *    `shipyard: { session: "<id>" }`). Absent header/flag = zero behavior
 *    change from default stateless `auto`.
 *  - Scoped to `(ownerKey, sessionId)` so two callers cannot collide on a
 *    chosen session string, bounded with FIFO eviction (`MAX_SESSIONS`) so an
 *    untrusted caller cannot grow memory without bound.
 *  - Hysteresis-preserving: once a session escalates to `standard` or
 *    `frontier`, subsequent turns never drop back to a lower tier (avoiding
 *    down/up oscillation on brief tool-less status turns), and the router
 *    stays on the current `(provider, model)` unless a genuine tier-up,
 *    capability requirement (e.g. tools / context window), or upstream
 *    failover forces a switch.
 *  - Cache-aware: tracks the approximate cached prompt prefix (`cachedTokens`)
 *    on the active model so `costOptimized()` weighs `cacheReadCostPerMTok`
 *    when ranking candidates within a session.
 */
import type { ModelTier } from '../router/candidates.js'
import type { RoutingHints } from '../types.js'

export type ModelChangeReason =
  | 'tier_escalation'
  | 'capability_required'
  | 'failover'
  | 'candidate_unavailable'
  | 'scope_restricted'

export interface SessionState {
  sessionId: string
  provider: string
  model: string
  tier: ModelTier
  /** Approximate prompt+completion prefix tokens warm in this model's KV cache. */
  cachedTokens: number
  updatedAt: number
}

export interface SessionPinStore {
  get(scopeKey: string): Promise<SessionState | undefined>
  set(scopeKey: string, state: SessionState): Promise<void>
  delete(scopeKey: string): Promise<void>
}

export const SESSION_TTL_MS = 60 * 60 * 1000 // 1 hour (covers Anthropic 5m–1h & OpenAI prefix caches)
export const MAX_SESSION_ENTRIES = 4_096

export class MemorySessionPinStore implements SessionPinStore {
  private readonly map = new Map<string, SessionState>()
  private readonly ttlMs: number
  private readonly maxEntries: number

  constructor(opts: { ttlMs?: number; maxEntries?: number } = {}) {
    this.ttlMs = opts.ttlMs ?? SESSION_TTL_MS
    this.maxEntries = opts.maxEntries ?? MAX_SESSION_ENTRIES
  }

  async get(scopeKey: string): Promise<SessionState | undefined> {
    const entry = this.map.get(scopeKey)
    if (!entry) return undefined
    if (Date.now() - entry.updatedAt > this.ttlMs) {
      this.map.delete(scopeKey)
      return undefined
    }
    return entry
  }

  async set(scopeKey: string, state: SessionState): Promise<void> {
    if (this.map.has(scopeKey)) {
      this.map.delete(scopeKey)
    } else if (this.map.size >= this.maxEntries) {
      const oldestKey = this.map.keys().next().value
      if (oldestKey !== undefined) this.map.delete(oldestKey)
    }
    this.map.set(scopeKey, state)
  }

  async delete(scopeKey: string): Promise<void> {
    this.map.delete(scopeKey)
  }

  get size(): number {
    return this.map.size
  }
}

const SESSION_ID_MAX_LEN = 128

/** Extract a sanitized opt-in session id from header or `shipyard.session` body field. */
export function resolveSessionId(
  headerValue: string | undefined | null,
  bodyPrefs: unknown,
): string | undefined {
  const fromHeader = typeof headerValue === 'string' ? headerValue.trim() : ''
  if (fromHeader.length > 0 && fromHeader.length <= SESSION_ID_MAX_LEN) {
    return fromHeader
  }
  if (bodyPrefs && typeof bodyPrefs === 'object') {
    const raw = (bodyPrefs as { session?: unknown }).session
    if (typeof raw === 'string') {
      const trimmed = raw.trim()
      if (trimmed.length > 0 && trimmed.length <= SESSION_ID_MAX_LEN) {
        return trimmed
      }
    }
  }
  return undefined
}

/** Build the tenant-isolated storage key for a session. */
export function sessionScopeKey(ownerKey: string, sessionId: string): string {
  return `${ownerKey}::${sessionId}`
}

/** Convert an existing session state into routing hints with hysteresis + cache context. */
export function sessionStateToHints(
  state: SessionState | undefined,
  sessionId: string,
): RoutingHints {
  if (!state) {
    return {
      session: {
        id: sessionId,
        activeSession: true,
      },
    }
  }
  return {
    prefer: {
      provider: state.provider,
      model: state.model,
    },
    session: {
      id: sessionId,
      activeSession: true,
      previousProvider: state.provider,
      previousModel: state.model,
      previousTier: state.tier,
      cachedTokens: state.cachedTokens,
    },
  }
}
