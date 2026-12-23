import type { ProviderCandidate, ModelMetadata, ModelTier, ZdrQualification } from '../router/candidates.js'
import {
  CATALOG_PRICE_VERSION,
  CURATED_CATALOG_CHECKED_AT,
  defaultZdrForRoute,
  findCatalogRow,
  type CatalogRoute,
} from '../catalog/models.js'
import type { AutoTierResult } from '../router/jev-tier.js'
import type { RoutingStrategy } from '../router/strategy.js'
import type { RouterEvent } from '../router/router.js'
import type { CacheStore } from '../router/cache.js'
import type { UsageRecorder } from '../router/usage.js'
import type { TelemetryReporter } from '../operator/reporter.js'
import type { ApiKeyStore } from './keys.js'
import type { X402Config } from './x402.js'
import type { DecisionProvider } from '../decisions/types.js'
import type { DecisionFeedbackRecorder } from '../router/decision-feedback.js'
import type { SpendTracker } from './spend.js'
import type { ProjectCapsConfig } from './project-caps.js'
import type { ProviderHealthTracker } from '../router/health.js'
import type { CreditStore } from '../tender/credit-store.js'
import type { ConversationAnchorStore } from './anchor.js'
import type { SessionPinStore } from './session-pin.js'
import type { ChannelStore } from './channels.js'

/** A verified x402 payment collected for one request. */
export interface X402PaymentInfo {
  /** Payer wallet when known (owner of the funding token account). */
  payer?: string
  /** Confirmed on-chain signature. */
  signature: string
  /** Whole USDC actually collected. */
  amountUsdc: number
}

export interface GatewayModelMetadata {
  route: string
  input_per_mtok: number | null
  output_per_mtok: number | null
  cache_read_per_mtok: number | null
  context_window: number | null
  tier: ModelTier | 'auto' | 'decision'
  tools: boolean
  reasoning: boolean
  source_url: string | null
  checked_at: string | null
  price_version?: string
  zdr_status?: ZdrQualification
  zdr_source_url?: string | null
  pin_only?: boolean
  uncensored?: boolean
  aliases?: string[]
  vendor_list_input_per_mtok?: number
  vendor_list_output_per_mtok?: number
}

export interface GatewayModel {
  id: string
  ownedBy?: string
  x_shipyard?: GatewayModelMetadata
}

/**
 * `/v1/decisions` route: typed-decision inference from a System One model
 * (e.g. TypeSafe Jev) — state + typed questions in, probabilistic typed
 * answers out. The route rides the same auth as chat: API keys, or a verified
 * x402 payment (`exact` flat or `upto` metered on the decision's usage).
 */
export interface DecisionsConfig {
  /** Decision backend serving the route. */
  provider: DecisionProvider
  /**
   * Models to advertise under `GET /v1/models` (owned by the provider, e.g.
   * `jev-latest`). Defaults to the provider's declared models, else
   * `jev-latest`.
   */
  models?: GatewayModel[]
}

/** One guardrail evaluation of a completed completion, quality + safety. */
export interface GuardrailResult {
  /** Request id of the evaluated completion. */
  requestId: string
  /** Model that produced the output, when known. */
  model?: string
  /** Probability the output is unsafe/harmful/off-instruction (0–1). */
  unsafe?: number
  /** Normalized answer quality (0–1, 1 = fully addresses the request). */
  quality?: number
  /** True when the evaluation crossed a flag threshold. */
  flagged: boolean
  /** Model that judged, for auditability. */
  judgedBy?: string
}

/**
 * Observe-only output guardrails: after a completion finishes, a decision
 * model scores the output for safety and answer quality — a fraction of a
 * cent at ~100ms, fire-and-forget so it never adds latency to the response.
 * Results flow to `onResult` for telemetry/escalation; responses are never
 * blocked or altered in this mode.
 */
export interface GuardrailsConfig {
  /** Decision backend used to judge outputs. */
  provider: DecisionProvider
  /** Backend model id per call; the provider applies its own default. */
  model?: string
  /** Flag when the unsafe probability exceeds this. Default 0.8. */
  flagUnsafeAbove?: number
  /** Flag when normalized quality falls below this. Default 0.25. */
  flagQualityBelow?: number
  /** Called with every evaluation result (fire-and-forget, never blocks). */
  onResult?: (result: GuardrailResult) => void
}

/** Minimal Tender surface the gateway needs (satisfied by `GatewayTender`). */
export interface GatewayTenderHook {
  minWaitMs?: number
  serve(ctx: {
    requestId: string
    surfaceId: string
    userId?: string
    userWallet?: string
    agentic?: boolean
  }): { placementId: string; usdcPerImpression: number; line: string } | null
  settle(args: {
    userId: string
    requestId: string
    model: string
    billedCostUsd: number
    measuredWaitMs: number
    placement: { placementId: string; usdcPerImpression: number; line: string }
    surfaceId: string
  }): Promise<unknown>
}

export interface GatewayConfig {
  /** Non-streaming auto-route per-model timeout. Omit for legacy behavior. */
  attemptTimeoutMs?: number

  /** Routable backends, exactly as passed to `Router`. */
  candidates: ProviderCandidate[]
  /** Routing strategy. Defaults to the Router default (`costOptimized`). */
  strategy?: RoutingStrategy
  /**
   * Model the savings baseline is priced against — what the caller would have
   * used directly. When set, every `request_completed` event carries
   * `baselineCostUsd`/`savedUsd`, so the operator can show provable savings.
   */
  baselineModel?: string
  pricingOverrides?: Record<string, Partial<ModelMetadata>>
  cache?: CacheStore
  usageRecorder?: UsageRecorder
  /** Additional observability hook, composed with the gateway's own capture. */
  onEvent?: (event: RouterEvent) => void
  /**
   * Operator telemetry reporter. When set, every routing decision, completion,
   * failover, retry, error, and cache event flows to the operator hub — so all
   * traffic through this gateway is captured centrally without per-app wiring.
   * Build one with `createTelemetryReporter({ url, source })`; the gateway owns
   * its `onEvent` but the caller owns its lifecycle (`flush`/`close`).
   */
  telemetry?: TelemetryReporter
  /** Static bearer keys. Empty/omitted ⇒ auth disabled (dev only; logs a warning). */
  apiKeys?: string[]
  /**
   * Per-request x402 charging (USDC on Solana). When set, inference routes
   * answer unauthenticated requests with a 402 payment challenge instead of a
   * 401, and a verified `X-PAYMENT` proof serves the request — Paybox or any
   * wallet can pay per call, no API key needed.
   */
  x402?: X402Config
  /** Called with each verified x402 payment (wire to `recordSettlement`). */
  onX402Payment?: (payment: X402PaymentInfo) => void
  /**
   * Per-request quality floor for requests that don't name a catalog model
   * (or name `auto`): the Router infers a minimum tier from the request shape
   * (prompt size, tools, requested output) and `costOptimized` then picks the
   * cheapest model that clears it. Explicit model names are always honored and
   * bypass the floor. Default off (plain cost-optimized routing). Pass a
   * function (may be async — e.g. `createJevTierInferrer`, content-aware
   * judgment) for custom logic.
   */
  autoTier?: boolean | ((params: import('../types.js').LLMChatParams) => AutoTierResult | Promise<AutoTierResult>)
  /**
   * Per-user API key store. When set, a request's `sk-shipyard-…` bearer resolves
   * to an account and the request is auto-attributed to that account's `userId`
   * (overriding the OpenAI `user` field) — so a developer's IDE traffic ties to
   * their wallet for routing rebates + Tender kickbacks. Composed with `apiKeys`.
   */
  walletNonceRegistry?: import('./keys-wallet.js').NonceRegistry
  keyStore?: ApiKeyStore
  /** Local bootstrap mode: allow unauthenticated requests while still resolving any issued key. */
  bootstrapAuth?: boolean
  cors?: { origins: string[] | '*' }
  /** Models advertised by `GET /v1/models`. Defaults to candidates' declared models. */
  models?: GatewayModel[]
  /**
   * Tender hook — monetize the request's wait state. On a qualifying wait during
   * a streaming request, `serve(ctx)` auctions a sponsored placement (remembered
   * as the account's current ad); on completion `settle(...)` attests the real,
   * billed impression and accrues the account's kickback. Streaming-only.
   */
  tender?: GatewayTenderHook
  /**
   * Credit ledger backing agent balances (top-up accruals and tender kickback
   * payouts). The SAME instance the tender is constructed with, so both
   * surfaces see one balance. Defaults to an in-memory store when omitted.
   */
  creditStore?: CreditStore
  /** Emit `x-shipyard-*` cost headers / trailer. Default true. */
  exposeCostHeaders?: boolean
  /** Per-key requests per minute for `POST /v1/route` (route preview). Default 60. */
  routePreviewPerMinute?: number
  /**
   * Typed-decision route (`POST /v1/decisions`) served by a System One model
   * (e.g. TypeSafe Jev). Off when omitted — the route 404s.
   */
  decisions?: DecisionsConfig
  /**
   * Observe-only output guardrails over completed completions. Off when
   * omitted. Never blocks or alters responses; results flow to `onResult`.
   */
  guardrails?: GuardrailsConfig
  /**
   * Judgment-loop recorder: joins `tier_decided` events with guardrail
   * outcomes per request id and aggregates per-tier quality/confidence plus
   * Jev fallback/latency/cost. Exposed at `GET /v1/decisions/feedback`.
   * Use `MemoryDecisionFeedback` (in `shipyard-inference/router`).
   */
  decisionFeedback?: DecisionFeedbackRecorder
  /** Port for `startGateway`. Default 8787. */
  port?: number
  /**
   * Provider circuit breaker forwarded to the Router: candidates whose
   * circuit is open are skipped during selection. Off when omitted.
   */
  health?: ProviderHealthTracker
  /**
   * Per-key spend circuit breaker. When set, keyed requests are checked
   * against a cumulative USD ceiling *before* serving (blocked requests get
   * a 402 with a top-up link — recoverable, never a dead session) and actual
   * cost is recorded after completion. Off when omitted.
   */
  spend?: SpendConfig
  /**
   * Per-project daily USD caps, persisted per UTC day. Applies only to keyed
   * requests whose account `projectId` has a configured cap; over-cap requests
   * get a 402 pointing at a USDC top-up in PayBox. Off when omitted.
   */
  projectCaps?: ProjectCapsConfig
  /**
   * Lifetime USD budget per Dock/Shipyard connection (OAuth-issued keys). A
   * connection's projectId starts with `prefix`; once its lifetime spend reaches
   * `budgetUsd`, every call is refused with 402 budget_exhausted. Off when omitted.
   */
  connectionBudget?: import('./connection-budget.js').ConnectionBudget
  /**
   * BYO upstream keys ("your key, your bill"). Each entry names a candidate id
   * (`provider`) and the env var holding the caller's own upstream API key.
   * When `process.env[apiKeyEnv]` is set, that candidate's decisions are tried
   * BEFORE shared-pool candidates and requests it serves are recorded as
   * `costUsd: 0` + `billed: false` (never debited from the shared balance).
   * When the env var is unset, the candidate is skipped entirely.
   */
  byok?: { provider: string; apiKeyEnv: string }[]
  /**
   * Conversation anchor — model continuity keyed on the API key. When set,
   * an `auto` request from an account is given a SOFT preference for the
   * candidate/model that served that account's last request (TTL 24h), so a
   * multi-turn conversation stays on the same model and a drained-and-refilled
   * agent resumes on it after a top-up. Preference only — never a hard pin;
   * an anchored candidate that's removed/offline falls through to normal
   * routing. Use `MemoryConversationAnchorStore` (in `shipyard-inference/
   * gateway`) or a durable store. Off when omitted.
   */
  conversationAnchor?: ConversationAnchorStore
  /**
   * Opt-in session pinning store (`x-shipyard-session` header or
   * `shipyard.session` body flag). Defaults to an internal bounded
   * `MemorySessionPinStore`; pass `false` to disable or a custom
   * `SessionPinStore` for shared persistence.
   */
  sessionPinStore?: SessionPinStore | false
  /**
   * Payment-channel registry (x402 `upto`). When set, an upto-scheme top-up
   * records the on-chain channel opened for the key here, so the key's balance
   * is provably backed by on-chain escrow (not a server float) and the channel
   * can be settled/refunded on close. Off when omitted (channels not recorded;
   * balances still draw down via the credit ledger).
   */
  channelStore?: ChannelStore
  /**
   * Request-ID lookup (`GET /v1/requests/:id`) ring bounds. The ring retains
   * METADATA ONLY per completed request (model/provider/tier/tokens/cost/
   * outcome/timings) — prompt and completion content are never recorded
   * (ZDR, tested in `test/request-lookup.test.ts`). Defaults: 5,000 records
   * over 24h (`REQUEST_RING_MAX` / `REQUEST_TTL_MS`).
   */
  requestLookup?: import('./requests.js').RequestLookupOptions
}

export interface SpendConfig {
  /** The `SpendTracker` itself (e.g. `new MemorySpendTracker({...})`). */
  tracker: SpendTracker
  /**
   * Top-up URL included in the 402 body so a drained agent can self-serve.
   * e.g. a MoonPay buy link (optionally with the wallet address pre-filled).
   */
  topUpUrl?: string
  /**
   * Optional project-level aggregate cap: once the SUM of recorded spend
   * across all keys crosses `ceilingUsd` within a `windowMs` window, every
   * keyed request is blocked with a 402 (body `cap: 'project'`) until the
   * window resets. Scopes to project `id` (default `'default'`).
   */
  project?: { ceilingUsd: number; windowMs: number; id?: string }
  /**
   * Optional per-key windowed budget: once a key's recorded spend within a
   * rolling `windowMs` window crosses `ceilingUsd`, that key's traffic is
   * blocked with a 402 (body `cap: 'key'` plus `spent`/`limit`/`resetsAt` so
   * portals can render "$15.20 / $18.00, resets at …"). Free/zero-cost
   * requests still pass while the window is not blown; a blown window stays
   * blocked (even at $0 cost) until it rolls over. Composes with the
   * cumulative ceiling above.
   */
  key?: { ceilingUsd: number; windowMs: number }
  /**
   * Optional per-minute rate ceiling (Hopscotch parity): a request is blocked
   * with a 402 (body `cap: 'rate'`) when the key's trailing-60s recorded
   * spend plus the incoming request's estimated billable cost crosses
   * `ceilingUsd`. The window is fixed at 60 seconds. Free/zero-cost requests
   * never trip it (a $0 bill is never refused), and requests whose cost
   * cannot be estimated (`auto` routing, unpriced models) fail OPEN — an
   * estimate failure never refuses traffic on this cap.
   */
  ratePerMinute?: { ceilingUsd: number }
}

const GATEWAY_DOC_SOURCE_URL = 'https://shipyard-inference.vercel.app/pricing.md'
const TYPESAFE_DOC_SOURCE_URL = 'https://api.typesafe.ai/v1/systemone'

function buildModelXShipyard(
  id: string,
  ownedBy: string | undefined,
  declared: ModelMetadata | undefined,
  overrides: Record<string, Partial<ModelMetadata>> | undefined,
): GatewayModelMetadata {
  if (id === 'auto' || id === 'shipyard-auto') {
    return {
      route: 'auto',
      input_per_mtok: null,
      output_per_mtok: null,
      cache_read_per_mtok: null,
      context_window: null,
      tier: 'auto',
      tools: true,
      reasoning: true,
      source_url: GATEWAY_DOC_SOURCE_URL,
      checked_at: CURATED_CATALOG_CHECKED_AT,
      price_version: CATALOG_PRICE_VERSION,
      zdr_status: 'provider_default',
      zdr_source_url: 'https://shipyard-inference.vercel.app/pricing.md#zero-data-retention',
      pin_only: false,
      uncensored: false,
    }
  }

  const routeHint =
    ownedBy === 'anthropic' ||
    ownedBy === 'openai' ||
    ownedBy === 'hopscotch' ||
    ownedBy === 'venice' ||
    ownedBy === 'subquadratic' ||
    ownedBy === 'nous' ||
    ownedBy === 'openrouter' ||
    ownedBy === 'ollama'
      ? (ownedBy as CatalogRoute)
      : undefined
  const cat = findCatalogRow(id, routeHint)
  const ov = overrides?.[id]
  const fallbackZdr = routeHint ? defaultZdrForRoute(routeHint, id) : undefined

  const inp = declared?.inputCostPerMTok ?? ov?.inputCostPerMTok ?? cat?.inputCostPerMTok
  const out = declared?.outputCostPerMTok ?? ov?.outputCostPerMTok ?? cat?.outputCostPerMTok
  const cacheRead =
    declared?.cacheReadCostPerMTok ??
    ov?.cacheReadCostPerMTok ??
    (cat ? cat.cacheReadCostPerMTok : undefined)
  const ctx = declared?.contextWindow ?? ov?.contextWindow ?? cat?.contextWindow
  const caps = declared?.capabilities ?? ov?.capabilities ?? cat?.capabilities ?? []
  const tier = declared?.tier ?? ov?.tier ?? cat?.tier ?? 'standard'
  const sourceUrl = declared?.sourceUrl ?? ov?.sourceUrl ?? cat?.source_url ?? null
  const checkedAt = declared?.checkedAt ?? ov?.checkedAt ?? cat?.checked_at ?? null
  const priceVersion =
    declared?.priceVersion ?? ov?.priceVersion ?? cat?.price_version ?? CATALOG_PRICE_VERSION
  const zdrStatus =
    declared?.zdrStatus ?? ov?.zdrStatus ?? cat?.zdr_status ?? fallbackZdr?.status ?? 'provider_default'
  const zdrSourceUrl =
    declared?.zdrSourceUrl ?? ov?.zdrSourceUrl ?? cat?.zdr_source_url ?? fallbackZdr?.sourceUrl ?? null
  const pinOnly = Boolean(declared?.pinOnly ?? ov?.pinOnly ?? cat?.pinOnly)
  const uncensored = Boolean(
    declared?.uncensored ?? ov?.uncensored ?? cat?.uncensored ?? caps.includes('uncensored'),
  )
  const aliases = declared?.aliases ?? cat?.aliases
  const vendorIn = declared?.vendorListInputPerMTok ?? cat?.vendorListInputPerMTok
  const vendorOut = declared?.vendorListOutputPerMTok ?? cat?.vendorListOutputPerMTok

  return {
    route: ownedBy ?? cat?.route ?? 'shipyard',
    input_per_mtok: inp !== undefined && Number.isFinite(inp) ? inp : null,
    output_per_mtok: out !== undefined && Number.isFinite(out) ? out : null,
    cache_read_per_mtok:
      cacheRead !== undefined && cacheRead !== null && Number.isFinite(cacheRead) ? cacheRead : null,
    context_window: ctx !== undefined && Number.isFinite(ctx) ? ctx : null,
    tier,
    tools: cat ? cat.tools : caps.includes('tools'),
    reasoning: cat ? cat.reasoning : caps.includes('reasoning'),
    source_url: sourceUrl,
    checked_at: checkedAt,
    price_version: priceVersion,
    zdr_status: zdrStatus,
    zdr_source_url: zdrSourceUrl,
    pin_only: pinOnly,
    uncensored,
    ...(aliases && aliases.length > 0 ? { aliases: [...aliases] } : {}),
    ...(vendorIn !== undefined ? { vendor_list_input_per_mtok: vendorIn } : {}),
    ...(vendorOut !== undefined ? { vendor_list_output_per_mtok: vendorOut } : {}),
  }
}

/**
 * Models to advertise: ALWAYS exposes the routable set — `auto` (when routing
 * candidates exist and either `config.models` includes it or `config.models` is
 * omitted), every candidate's declared models, any extra explicit `config.models`,
 * and decision models (when `/v1/decisions` is on). Public and authenticated
 * callers receive the exact same list, enriched with `x_shipyard` metadata from
 * the single sourced catalog.
 */
export function resolveModelList(config: GatewayConfig): GatewayModel[] {
  const out: GatewayModel[] = []
  const seen = new Set<string>()
  const declaredByKey = new Map<string, { ownedBy: string; meta: ModelMetadata }>()
  for (const candidate of config.candidates) {
    for (const model of candidate.models ?? []) {
      if (!declaredByKey.has(model.model)) {
        declaredByKey.set(model.model, { ownedBy: candidate.id, meta: model })
      }
    }
  }

  const pushChatModel = (id: string, ownedBy?: string, explicitX?: GatewayModelMetadata) => {
    if (seen.has(id)) return
    seen.add(id)
    const decl = declaredByKey.get(id)
    const owner = ownedBy ?? decl?.ownedBy ?? 'shipyard'
    out.push({
      id,
      ownedBy: owner,
      x_shipyard:
        explicitX ?? buildModelXShipyard(id, owner, decl?.meta, config.pricingOverrides),
    })
  }

  if (config.models && config.models.length > 0) {
    for (const m of config.models) {
      pushChatModel(m.id, m.ownedBy, m.x_shipyard)
    }
    // Ensure every routable candidate model is listed too (no hidden routable ids).
    for (const [id, decl] of declaredByKey) {
      pushChatModel(id, decl.ownedBy)
    }
  } else {
    if (config.candidates.length > 0) {
      pushChatModel('auto', 'shipyard')
    }
    for (const [id, decl] of declaredByKey) {
      pushChatModel(id, decl.ownedBy)
    }
  }

  if (config.decisions) {
    const models: GatewayModel[] =
      config.decisions.models ??
      (config.decisions.provider.models ?? ['jev-latest']).map((id) => ({
        id,
        ownedBy: config.decisions!.provider.id,
      }))
    for (const m of models) {
      if (seen.has(m.id)) continue
      seen.add(m.id)
      const owner = m.ownedBy ?? config.decisions.provider.id
      out.push({
        id: m.id,
        ownedBy: owner,
        x_shipyard: m.x_shipyard ?? {
          route: owner,
          input_per_mtok: m.id.startsWith('stub') ? 0 : 0.042,
          output_per_mtok: 0,
          cache_read_per_mtok: null,
          context_window: 32_000,
          tier: 'decision',
          tools: false,
          reasoning: false,
          source_url: TYPESAFE_DOC_SOURCE_URL,
          checked_at: CURATED_CATALOG_CHECKED_AT,
          price_version: CATALOG_PRICE_VERSION,
          zdr_status: 'provider_default',
          zdr_source_url: TYPESAFE_DOC_SOURCE_URL,
          pin_only: false,
          uncensored: false,
        },
      })
    }
  }
  return out
}
