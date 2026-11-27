/**
 * Shared BILLABLE GATES for both chat surfaces (`/v1/chat/completions` and
 * `/v1/messages`): the operator pause-all kill switch, the per-minute rate
 * cap, and the keyScope refusal body. The surfaces previously drifted — the
 * Anthropic path ran the full billable pipeline (authOrPayment → router.chat
 * → recordProjectSpend) with NO pause gate, NO keyScope pre-flight and NO
 * rate cap — so the gate DECISIONS live here, once, and each surface wraps
 * the resulting inner error body in its own envelope (OpenAI `{ error: … }`,
 * Anthropic `{ type: 'error', error: … }`).
 *
 * ── DECISION: the two caps fail in OPPOSITE directions on unestimateable
 * traffic (A.4 spec review ruling) ──────────────────────────────────────────
 *
 * The RATE CAP fails OPEN on a null estimate (auto / unknown / unpriced):
 * a throttle is only a guardrail, and a false block strands legitimate
 * traffic — worse than a momentarily over-quota burst. A $0 estimate never
 * refuses on the rate cap either.
 *
 * The PAUSE fails CLOSED on a null estimate: it is the operator's kill
 * switch, and a false allow defeats its purpose — an `auto` request routes
 * to PRICED candidates and records real spend, exactly the traffic the
 * switch exists to stop. While paused, ONLY an estimate of exactly $0
 * (priced-free, e.g. an Ollama-only ladder) passes; null BLOCKS with the
 * paused body.
 *
 * Refusals are rejected_pre_flight outcomes: zero upstream attempts, $0.
 */
import type { GatewayConfig } from './config.js'
import type { RoutingHints } from '../types.js'
import { spendPauseState } from './spend-pause.js'

/** Fixed window of the per-minute rate cap. */
export const RATE_WINDOW_MS = 60_000

/** Inner gate-refusal body — each surface wraps it in its own envelope. */
export type GateBody = Record<string, unknown>

export interface GateDecision {
  blocked: boolean
  /** Only set when `blocked` — the HTTP status the surface must return. */
  status?: 402 | 403 | 503
  /** Only set when `blocked` — the INNER error body (envelope added by caller). */
  body?: GateBody
}

/** Inner body of every pause refusal (`cap: 'paused'`). */
export function spendPausedBody(): GateBody {
  return {
    message: 'All spending is paused by the operator. Free ($0) traffic is still served.',
    type: 'spending_paused',
    code: null,
    param: null,
    cap: 'paused',
  }
}

/**
 * Operator pause-all gate. Runs on every chat request AFTER auth/payment and
 * BEFORE every spend check (a paused gateway refuses regardless of ceilings;
 * unauthenticated callers get 401, never the pause body).
 *
 * FAIL-CLOSED (see module DECISION): passes only an estimate of exactly $0;
 * a null estimate (auto / unknown / unpriced) blocks.
 */
export function evaluateSpendPause(estimate: number | null): GateDecision {
  if (!spendPauseState.paused) return { blocked: false }
  if (estimate !== null && estimate <= 0) return { blocked: false }
  return { blocked: true, status: 503, body: spendPausedBody() }
}

/**
 * Per-minute rate ceiling gate over the key's trailing-60s recorded spend.
 * FAIL-OPEN (see module DECISION): an unestimateable request (null) and a $0
 * estimate are never refused — only a KNOWN billable cost can trip this cap.
 * `$0-never-refused` and the protected at-ceiling-blocks-even-zero-cost path
 * (per-key windowed budget) are untouched by this gate.
 */
export function evaluateRateCap(
  config: GatewayConfig,
  spendKey: string | undefined,
  estimate: number | null,
): GateDecision {
  const spend = config.spend
  const rateCap = spend?.ratePerMinute
  if (!spend || !spendKey || !rateCap) return { blocked: false }
  const rateWindow = { ceilingUsd: rateCap.ceilingUsd, windowMs: RATE_WINDOW_MS }
  if (
    estimate !== null &&
    estimate > 0 &&
    spend.tracker.checkRate?.(spendKey, rateWindow, estimate) === 'block'
  ) {
    return {
      blocked: true,
      status: 402,
      body: {
        message:
          'Per-minute spend ceiling exceeded. Wait for the window to roll over, or lower request cost.',
        type: 'spend_ceiling_exceeded',
        code: 'key_ceiling_reached',
        param: null,
        cap: 'rate',
        spent: spend.tracker.rateSpent?.(spendKey, rateWindow) ?? 0,
        limit: rateCap.ceilingUsd,
        ...(spend.topUpUrl ? { topUpUrl: spend.topUpUrl } : {}),
      },
    }
  }
  return { blocked: false }
}

/** Inner body of every keyScope pinned refusal (`key_scope_violation`, 403). */
export function keyScopeViolationBody(violation: {
  allowedProviders?: string[]
  allowedModels?: string[]
}): GateBody {
  return {
    message: 'This API key is restricted to providers/models outside its allowed scope.',
    type: 'key_scope_violation',
    code: null,
    param: null,
    ...(violation.allowedProviders ? { allowedProviders: violation.allowedProviders } : {}),
    ...(violation.allowedModels ? { allowedModels: violation.allowedModels } : {}),
  }
}

/**
 * Merge a pinned model's explicit hints over the existing routing hints while
 * PRESERVING the keyScope hint (merge, never clobber). The keyScopeViolation
 * pre-flight is the first line of defense for out-of-scope pins; this keeps
 * the router's own scope filter armed as defense-in-depth even if that
 * refusal ever misses — an in-scope pin routes exactly as before, now WITH
 * the scope filter in the hints instead of silently without it.
 */
export function pinHintsPreservingKeyScope(
  existing: RoutingHints | undefined,
  explicit: RoutingHints,
): RoutingHints {
  return existing?.keyScope ? { ...explicit, keyScope: existing.keyScope } : explicit
}
