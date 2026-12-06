/**
 * Request-ID lookup with tested zero-data retention (ZDR) — Track B.1.
 *
 * The gateway keeps a bounded, in-memory ring of completed-request records
 * (model/provider/tier/token counts/cost/outcome/billed/timings ONLY) so the
 * same bearer that made a call can look it up later by its request id —
 * `GET /v1/requests/:id`. Prompt and completion content are NEVER recorded:
 * the retention surface is an explicit allow-list of metadata fields, and the
 * needle test in `test/request-lookup.test.ts` submits a distinctive prompt
 * string and asserts it never reappears. ZDR is a tested property, not a
 * promise.
 *
 * Bounds (~5k records / 24h): `REQUEST_RING_MAX` / `REQUEST_TTL_MS`, with a
 * smaller deployment knob via `config.requestLookup`. The ring is per-app
 * (fresh in `createGatewayApp`); lookup is O(1), TTL pruning walks the ring
 * on insert (O(n) per add — fine at 5k, revisit if the cap grows).
 * a record dropped by the ring 404s on lookup, never a 500.
 *
 * Auth: a bearer key sees only its own requests (records are owned by the
 * resolved account's `userId`, or by the raw bearer when static keys are
 * used — one static key can never read another's records). An operator token
 * may look up ANY request; lookups across owners answer 404, revealing
 * nothing about other tenants' traffic.
 *
 * Operator tokens follow the `spend-pause.ts` wiring pattern: a module-level
 * shared set, populated by the host process (gateway + operator console run
 * in the SAME appliance process) via `setRequestLookupOperatorTokens`. With
 * no tokens set the operator path is closed (never fail-open).
 */
import { checkBearer } from './auth.js'

/** Ring ceiling: at most this many records are retained. */
export const REQUEST_RING_MAX = 5_000

/** Retention window: records older than this are dropped on touch/insert. */
export const REQUEST_TTL_MS = 24 * 60 * 60 * 1000

/** Token counts for a completed request (None when the upstream reported no usage). */
export interface RequestTokens {
  inputTokens: number
  outputTokens: number
}

/**
 * A retained request record. The FIELD SET is the ZDR contract: metadata
 * only. Never add prompt/completion/body/content fields here.
 */
export interface RequestRecord {
  id: string
  /** Owning identity: `acct:<userId>` (key store) or `key:<bearer>` (static keys). */
  owner: string
  createdAt: number
  model?: string
  provider?: string
  tier?: string
  tokens?: RequestTokens
  costUsd?: number
  /** Published price catalog version governing billing for this request. */
  priceVersion?: string
  /** False when served on the caller's own upstream key (BYOK) — never debited. */
  billed?: boolean
  /** Classified terminal outcome (docs/billing-outcomes.md). */
  outcome?: string
  /** Time-to-first-token, ms (null when no content token was flushed). */
  ttftMs?: number | null
  /** Request-start to end-of-stream, ms. */
  durationMs?: number
}

/** Deployment knob (config only adjusts the ring bounds — nothing else). */
export interface RequestLookupOptions {
  maxRecords?: number
  ttlMs?: number
}

export class RequestRecordRing {
  private readonly max: number
  private readonly ttlMs: number
  private readonly records = new Map<string, RequestRecord>()

  constructor(opts?: RequestLookupOptions) {
    this.max = opts?.maxRecords && opts.maxRecords > 0 ? opts.maxRecords : REQUEST_RING_MAX
    this.ttlMs = opts?.ttlMs && opts.ttlMs > 0 ? opts.ttlMs : REQUEST_TTL_MS
  }

  /** Retain a record; evicts the oldest beyond the ceiling, drops expired entries. */
  add(record: RequestRecord): void {
    const now = Date.now()
    for (const [id, existing] of this.records) {
      if (now - existing.createdAt > this.ttlMs) this.records.delete(id)
    }
    this.records.set(record.id, record)
    while (this.records.size > this.max) {
      const oldest = this.records.keys().next().value
      if (oldest === undefined) break
      this.records.delete(oldest)
    }
  }

  /** Look up by id; an expired record is dropped on read and reported absent. */
  lookup(id: string, now: number = Date.now()): RequestRecord | undefined {
    const record = this.records.get(id)
    if (!record) return undefined
    if (now - record.createdAt > this.ttlMs) {
      this.records.delete(id)
      return undefined
    }
    return record
  }

  get size(): number {
    return this.records.size
  }
}

// Shared operator-token registry (spend-pause.ts pattern): the gateway app and
// the operator console mount into the SAME process, so a module-level set is
// the whole state machine. Never fail-open — an empty set means no operator
// lookups at all.
const requestLookupState: { operatorTokens: string[] } = { operatorTokens: [] }

/** Wire the deployment's operator tokens into the lookup route (host process only). */
export function setRequestLookupOperatorTokens(tokens: string[]): void {
  requestLookupState.operatorTokens = [...tokens]
}

/** True when the presented bearer is a configured operator token. */
export function isRequestLookupOperator(authHeader: string | undefined): boolean {
  // Read the token list ONCE: a mid-flight rotation to [] must not tear
  // between the length guard and the check (checkBearer([], …) is permissive).
  const tokens = requestLookupState.operatorTokens
  return tokens.length > 0 && checkBearer(tokens, authHeader)
}

/**
 * The retention allow-list — the exact field set a lookup response may carry.
 * Mirrors `RequestRecord`; anything not listed here is stripped, so the HTTP
 * surface can't leak even if a record ever grew an extra field.
 */
const RETAINED_FIELDS = [
  'id',
  'createdAt',
  'model',
  'provider',
  'tier',
  'tokens',
  'costUsd',
  'priceVersion',
  'billed',
  'outcome',
  'ttftMs',
  'durationMs',
] as const

/**
 * Project a record down to the retained (ZDR-safe) field set for the response
 * body. The internal `owner` identity (acct:/key:) is deliberately excluded —
 * it is bookkeeping, not caller data.
 */
export function toLookupResponse(record: RequestRecord): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const field of RETAINED_FIELDS) {
    if (record[field] !== undefined) out[field] = record[field]
  }
  return out
}
