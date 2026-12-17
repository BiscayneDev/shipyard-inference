import type {
  LLMChatParams,
  LLMResponse,
  LLMProvider,
  UsageInfo,
  LLMStreamEvent,
  LLMStreamOptions,
} from '../types.js'
import type { ModelMetadata, ModelTier, ProviderCandidate } from './candidates.js'
import { TIER_RANK } from './candidates.js'
import type { AutoTierResult, TierDecision } from './jev-tier.js'
import { inferTier } from './auto-tier.js'
import type { CacheStore } from './cache.js'
import { cacheKey, cacheScope } from './cache.js'
import { responseToStream } from '../stream.js'
import type { CompressionTransform } from './compress.js'
import {
  NoCapableModelError,
  PinnedModelSubstitutedError,
  assertPinnedModelNotSubstituted,
  isRetryable,
} from './errors.js'
import { CATALOG_PRICE_VERSION } from '../catalog/models.js'
import { ProviderHealthTracker } from './health.js'
import { computeActualCostUsd, computeBaselineCostUsd, resolveModelMetadata } from './pricing.js'
import type { UsageRecorder } from './usage.js'
import { type RetryPolicy, nextRetryDelayMs, sleep } from './retry.js'
import { type RoutingDecision, type RoutingStrategy, costOptimized, failover } from './strategy.js'
import { VideoRouter, type VideoRouterEvent } from './video.js'

export type TierDecidedEvent = Extract<RouterEvent, { type: 'tier_decided' }>

/** Result of {@link Router.preview}: the first planned choice and its tier judgment. */
export interface RoutePreview {
  decision: RoutingDecision
  /** Params after compression — the exact params selection ran on. */
  params: LLMChatParams
  /** Present when auto-tier produced a judgment (absent with no tier policy). */
  tier?: TierDecidedEvent
}

export type RouterEvent =
  | { type: 'cache_hit'; key: string }
  | { type: 'cache_miss'; key: string }
  | {
      type: 'route_selected'
      candidateId: string
      model?: string
      estimatedCostUsd?: number
      attempt: number
    }
  | { type: 'route_success'; candidateId: string; model?: string; attempt: number }
  | { type: 'failover'; candidateId: string; model?: string; attempt: number; error: unknown }
  | {
      /** The quality floor chosen for an `auto` request, with its evidence. */
      type: 'tier_decided'
      tier: ModelTier
      source: 'jev' | 'structural'
      jevTier?: ModelTier
      structuralTier?: ModelTier
      confidence?: number
      needsReasoning?: number
      latencyMs?: number
      decidedBy?: string
      usage?: { inputTokens: number; outputTokens: number }
      /** True when the decision was served from the inferrer's cache. */
      cached?: boolean
      /** Pre-clamp tier when a client min/max tier changed the judgment. */
      decidedTier?: ModelTier
      /** True when a client min/max tier changed the judgment. */
      clamped?: boolean
      /** True when a low-confidence judgment was escalated one tier (fail-up). */
      escalated?: boolean
    }
  | {
      type: 'retry'
      candidateId: string
      model?: string
      attempt: number
      retryAttempt: number
      delayMs: number
      error: unknown
    }
  | { type: 'route_error'; candidateId: string; model?: string; attempt: number; error: unknown }
  | {
      type: 'request_completed'
      candidateId: string
      model?: string
      usage?: UsageInfo
      actualCostUsd?: number
      /** Cost the same request would have incurred on `baselineModel`, direct/uncached. */
      baselineCostUsd?: number
      /** `baselineCostUsd − actualCostUsd` when both are known (≥ 0 in practice). */
      savedUsd?: number
      /** Savings split for auditability. */
      routingSavingsUsd?: number
      cachingSavingsUsd?: number
      compressionSavingsUsd?: number
      /** Frozen baseline path for the savings report. */
      baselineModel?: string
      /** Customer request class used to keep the baseline scoped honestly. */
      requestClass?: string
      userId?: string
      latencyMs: number
      /** True when the caller pinned a specific provider/model via `routingHints.pin`. */
      pinned?: boolean
      /** Catalog price version governing billing for this request. */
      priceVersion?: string
      /**
       * False when the request was served on a BYO (own-key) candidate — the
       * caller pays the upstream directly, so nothing is debited. Absent
       * otherwise.
       */
      billed?: boolean
    }

export interface RouterOptions {
  /** Non-streaming auto-route attempt budget; pinned calls only honor caller abort. */
  attemptTimeoutMs?: number

  candidates: ProviderCandidate[]
  /** Selection strategy. Defaults to `costOptimized()`. */
  strategy?: RoutingStrategy
  /** Pricing/capability overrides merged below per-candidate metadata. */
  pricingOverrides?: Record<string, Partial<ModelMetadata>>
  /** Optional response cache. Off when omitted. */
  cache?: CacheStore
  /** Optional pre-routing transform (e.g. context compression). Off when omitted. */
  compress?: CompressionTransform
  /** Observability hook for routing/failover events. */
  onEvent?: (event: RouterEvent) => void
  /** Optional sink for completed-request usage/$ telemetry. Off when omitted. */
  usageRecorder?: UsageRecorder
  /**
   * Fixed reference model for the savings baseline — the model the caller would
   * otherwise have called direct. When omitted, the baseline falls back to each
   * request's own `params.model` (the model it asked for), so savings are
   * measured against the intended model per call. `baselineCostUsd`/`savedUsd`
   * land on every `request_completed`; if neither a fixed baseline nor a
   * requested model is available, no savings are claimed.
   */
  baselineModel?: string
  /**
   * Per-candidate retry-with-jitter on retryable errors, before failing over to
   * the next candidate. Off by default (`maxRetries: 0`).
   */
  retry?: RetryPolicy
  /** Max number of candidates to try. Defaults to "try them all". */
  maxRetries?: number
  /**
   * Per-candidate circuit breaker. Candidates whose circuit is open are
   * skipped during selection (no wasted request); attempt outcomes feed
   * `recordSuccess`/`recordFailure` automatically. Off when omitted.
   */
  health?: ProviderHealthTracker
  /**
   * Per-request quality floor. When `true`, the router infers a tier from each
   * request (prompt size, tools, output budget — see `inferTier`) and applies it
   * as `routingHints.tier`, so selection picks the cheapest model that's *good
   * enough* rather than the globally cheapest. Pass a function for custom logic —
   * it may be async (e.g. `createJevTierInferrer`, which asks a System One
   * model to judge request content before routing; its timeout/fallback keeps
   * routing available when the decision backend is down).
   * An explicit `params.routingHints.tier` always overrides this.
   */
  autoTier?: boolean | ((params: LLMChatParams) => AutoTierResult | Promise<AutoTierResult>)
  /** Candidates with video-capable models, forwarded to {@link VideoRouter}. */
  videoCandidates?: ProviderCandidate[]
  /** Poll interval (ms) for video generation polling. Default 5000. */
  videoPollIntervalMs?: number
  /** Max poll attempts for video generation polling. Default 60. */
  videoMaxPollAttempts?: number
  /**
   * BYO upstream keys: `{ provider: candidateId, apiKeyEnv }` entries. A
   * candidate whose id matches and whose env var is set is tried BEFORE
   * shared-pool candidates; requests it serves cost the caller $0 (their own
   * upstream bill). Candidates whose env var is unset are skipped entirely.
   */
  byok?: { provider: string; apiKeyEnv: string }[]
}

/**
 * A cost-aware, failover-capable router that is itself an `LLMProvider`, so it
 * composes: a `Router` can be a candidate of another `Router`, the primary or
 * fallback of `withFailover`, or a drop-in wherever an `LLMProvider` is
 * expected. Payment (x402-on-Solana) lives *below* the router, inside the
 * `fetch` each candidate provider was constructed with — the router only ever
 * sees a slow-but-successful call or a thrown error.
 */
export class Router implements LLMProvider {
  private readonly opts: RouterOptions
  private readonly strategy: RoutingStrategy
  private _video?: VideoRouter

  constructor(opts: RouterOptions) {
    if (opts.candidates.length === 0) {
      throw new Error('[shipyard-inference] Router requires at least one candidate')
    }
    this.opts = opts
    this.strategy = opts.strategy ?? costOptimized()
  }

  /** Lazy video router; created on first access from the router's options. */
  get video(): VideoRouter {
    if (!this._video) {
      this._video = new VideoRouter({
        candidates: this.opts.videoCandidates ?? this.opts.candidates,
        pricingOverrides: this.opts.pricingOverrides,
        onEvent: this.opts.onEvent as ((event: VideoRouterEvent) => void) | undefined,
        pollIntervalMs: this.opts.videoPollIntervalMs,
        maxPollAttempts: this.opts.videoMaxPollAttempts,
      })
    }
    return this._video
  }

  private async prepareChat(params: LLMChatParams) {
    const scope = this.opts.cache && this.opts.compress ? cacheScope(params) : undefined
    const compressed = this.opts.compress ? await this.opts.compress(params) : params
    // A transform dropping identity or changing routing constraints must bypass both cache paths.
    const eligible = this.opts.cache && (scope === undefined || scope === cacheScope(compressed))
    return { compressed, key: eligible ? cacheKey(compressed) : undefined }
  }

  async chat(params: LLMChatParams, opts?: LLMStreamOptions): Promise<LLMResponse> {
    const { compressed, key } = await this.prepareChat(params)
    if (this.opts.cache && key) {
      const hit = await this.opts.cache.get(compressed)
      if (hit) {
        this.emit({ type: 'cache_hit', key })
        return hit
      }
      this.emit({ type: 'cache_miss', key })
    }

    opts?.signal?.throwIfAborted()
    const decisions = await this.plan(compressed)
    if (decisions.length === 0) {
      throw new NoCapableModelError(
        '[shipyard-inference] No candidate model satisfies the routing hints',
      )
    }

    const limit = params.routingHints?.noFallback ? 1 : Math.min(decisions.length, this.opts.maxRetries ?? decisions.length)
    let lastError: unknown

    for (let attempt = 0; attempt < limit; attempt++) {
      const decision = decisions[attempt]!
      this.emit({
        type: 'route_selected',
        candidateId: decision.candidate.id,
        model: decision.model,
        estimatedCostUsd: decision.estimatedCostUsd,
        attempt,
      })

      let retryAttempt = 0
      for (;;) {
        const startedAt = performance.now()
        try {
          const res = await this.chatAttempt(decision, compressed, opts?.signal)
          if (this.isPinned(compressed)) {
            assertPinnedModelNotSubstituted(decision.model, res.model, decision.meta?.aliases)
          }
          const exactModel = res.model && res.model !== 'stub' && res.model !== 'mock'
            ? (decision.model ?? res.model)
            : (decision.model ?? res.model)
          const stampedRes = exactModel ? { ...res, model: exactModel } : res
          if (this.opts.cache && key) await this.opts.cache.set(compressed, stampedRes)
          this.opts.health?.recordSuccess(decision.candidate.id)
          this.emit({
            type: 'route_success',
            candidateId: decision.candidate.id,
            model: exactModel,
            attempt,
          })
          this.recordCompletion(
            { ...decision, model: exactModel },
            stampedRes.usage,
            performance.now() - startedAt,
            compressed.metadata?.userId,
            compressed.model,
            this.isPinned(compressed),
            compressed.metadata?.requestClass as string | undefined,
          )
          return stampedRes
        } catch (error) {
          lastError = error
          opts?.signal?.throwIfAborted()
          this.opts.health?.recordFailure(decision.candidate.id)
          if (!params.routingHints?.noFallback && this.shouldRetry(retryAttempt, error)) {
            await this.delayRetry(decision, attempt, retryAttempt, error)
            retryAttempt++
            continue
          }
          const hasMore = attempt < limit - 1
          if (hasMore && isRetryable(error)) {
            this.emit({
              type: 'failover',
              candidateId: decision.candidate.id,
              model: decision.model,
              attempt,
              error,
            })
            break
          }
          this.emit({
            type: 'route_error',
            candidateId: decision.candidate.id,
            model: decision.model,
            attempt,
            error,
          })
          throw error
        }
      }
    }

    throw lastError
  }

  private async chatAttempt(decision: RoutingDecision, params: LLMChatParams, parent?: AbortSignal): Promise<LLMResponse> {
    const provider = decision.candidate.provider
    if (params.routingHints?.noFallback && !provider.chatOnce) throw new Error('Selected provider does not support bounded chat')
    const chat = params.routingHints?.noFallback ? provider.chatOnce! : provider.chat
    const invoke = (signal?: AbortSignal) => chat.call(provider, { ...params, model: decision.model ?? params.model }, { signal })
    const requestedMs = params.routingHints?.attemptTimeoutMs ?? this.opts.attemptTimeoutMs
    const ms = this.isPinned(params) || !Number.isFinite(requestedMs) || requestedMs! <= 0 ? undefined : requestedMs
    if (!ms && !parent) return invoke()
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    let abort: (() => void) | undefined
    const stopped = new Promise<never>((_, reject) => {
      abort = () => { controller.abort(parent?.reason); reject(parent?.reason ?? new Error('client aborted')) }
      parent?.addEventListener('abort', abort, { once: true })
      if (parent?.aborted) abort()
      if (ms && ms > 0) timer = setTimeout(() => {
        const error = Object.assign(new Error(`provider attempt timeout after ${ms}ms`), { code: 'ETIMEDOUT' })
        controller.abort(error)
        reject(error)
      }, ms)
    })
    try {
      controller.signal.throwIfAborted()
      return await Promise.race([
        invoke(controller.signal),
        stopped,
      ])
    } finally {
      if (timer) clearTimeout(timer)
      if (abort) parent?.removeEventListener('abort', abort)
    }
  }

  /**
   * Streaming variant of {@link chat}. Reuses the same selection/failover loop,
   * with one added rule: **fail over only before the first content event.** Once
   * any token has been emitted to the consumer the request is committed — later
   * errors propagate rather than retrying, since emitted tokens can't be unsent
   * and re-running on another model would duplicate output. The cache is written
   * only on a clean `done`.
   */
  async *chatStream(
    params: LLMChatParams,
    opts?: LLMStreamOptions,
  ): AsyncIterable<LLMStreamEvent> {
    const { compressed, key } = await this.prepareChat(params)
    if (this.opts.cache && key) {
      const hit = await this.opts.cache.get(compressed)
      if (hit) {
        this.emit({ type: 'cache_hit', key })
        yield* responseToStream(hit)
        return
      }
      this.emit({ type: 'cache_miss', key })
    }

    const decisions = await this.plan(compressed)
    if (decisions.length === 0) {
      throw new NoCapableModelError(
        '[shipyard-inference] No candidate model satisfies the routing hints',
      )
    }

    const limit = Math.min(decisions.length, this.opts.maxRetries ?? decisions.length)
    let lastError: unknown
    let committed = false

    for (let attempt = 0; attempt < limit; attempt++) {
      const decision = decisions[attempt]!
      this.emit({
        type: 'route_selected',
        candidateId: decision.candidate.id,
        model: decision.model,
        estimatedCostUsd: decision.estimatedCostUsd,
        attempt,
      })

      let retryAttempt = 0
      for (;;) {
        const startedAt = performance.now()
        try {
          for await (const event of this.streamFromDecision(decision, compressed, opts)) {
            if (event.type === 'done') {
              if (this.isPinned(compressed)) {
                assertPinnedModelNotSubstituted(
                  decision.model,
                  event.response.model,
                  decision.meta?.aliases,
                )
              }
              const exactModel = decision.model ?? event.response.model
              const stampedResponse = exactModel
                ? { ...event.response, model: exactModel }
                : event.response
              if (this.opts.cache && key) await this.opts.cache.set(compressed, stampedResponse)
              this.opts.health?.recordSuccess(decision.candidate.id)
              this.emit({
                type: 'route_success',
                candidateId: decision.candidate.id,
                model: exactModel,
                attempt,
              })
              this.recordCompletion(
                { ...decision, model: exactModel },
                stampedResponse.usage,
                performance.now() - startedAt,
                compressed.metadata?.userId,
                compressed.model,
                this.isPinned(compressed),
                compressed.metadata?.requestClass as string | undefined,
              )
              yield { ...event, response: stampedResponse }
              continue
            } else {
              committed = true
            }
            yield event
          }
          return
        } catch (error) {
          lastError = error
          this.opts.health?.recordFailure(decision.candidate.id)
          // Retry the same candidate only before any token is emitted.
          if (!committed && this.shouldRetry(retryAttempt, error)) {
            await this.delayRetry(decision, attempt, retryAttempt, error)
            retryAttempt++
            continue
          }
          const hasMore = attempt < limit - 1
          if (!committed && isRetryable(error) && hasMore) {
            this.emit({
              type: 'failover',
              candidateId: decision.candidate.id,
              model: decision.model,
              attempt,
              error,
            })
            break
          }
          this.emit({
            type: 'route_error',
            candidateId: decision.candidate.id,
            model: decision.model,
            attempt,
            error,
          })
          throw error
        }
      }
    }

    throw lastError
  }

  /** Stream from a decision, adapting non-streaming providers via `responseToStream`. */
  private async *streamFromDecision(
    decision: RoutingDecision,
    params: LLMChatParams,
    opts?: LLMStreamOptions,
  ): AsyncIterable<LLMStreamEvent> {
    const chatParams = { ...params, model: decision.model ?? params.model }
    const provider = decision.candidate.provider
    if (provider.chatStream) {
      yield* provider.chatStream(chatParams, opts)
    } else {
      yield* responseToStream(await provider.chat(chatParams))
    }
  }

  /**
   * Route preview: the SAME compression + `resolvePlan` the chat path runs, with
   * no cache lookup, no model call, no usage/spend recording, and no events
   * emitted. Returns the first planned decision (what chat tries first) and the
   * tier judgment that produced it.
   */
  async preview(params: LLMChatParams): Promise<RoutePreview> {
    const compressed = this.opts.compress ? await this.opts.compress(params) : params
    const { decisions, tierEvent } = await this.resolvePlan(compressed)
    if (decisions.length === 0) {
      throw new NoCapableModelError('[shipyard-inference] No candidate model satisfies the routing hints')
    }
    return { decision: decisions[0]!, params: compressed, ...(tierEvent ? { tier: tierEvent } : {}) }
  }

  /** Selection for chat: resolves the plan, then emits the tier judgment it was based on. */
  private async plan(params: LLMChatParams): Promise<RoutingDecision[]> {
    const { decisions, tierEvent } = await this.resolvePlan(params)
    if (tierEvent) this.emit(tierEvent)
    return decisions
  }

  private async resolvePlan(params: LLMChatParams): Promise<{ decisions: RoutingDecision[]; tierEvent?: TierDecidedEvent }> {
    // Hard pin short-circuits selection entirely.
    const pin = params.routingHints?.pin
    if (pin) {
      const candidate = pin.provider
        ? this.opts.candidates.find((c) => c.id === pin.provider)
        : this.opts.candidates[0]
      if (!candidate) {
        throw new NoCapableModelError(
          `[shipyard-inference] Pinned provider '${pin.provider}' not found among candidates`,
        )
      }
      // Attach the declared pricing metadata so pinned requests still carry
      // full cost telemetry — usage recording, baseline/savings math, and the
      // Tender attestation gate (which requires a real billed cost > 0) all
      // read `meta`; without it a pinned request reports $0 cost.
      const requested = pin.model ?? params.model
      const declared = requested
        ? (candidate.models ?? []).find((m) => m.model === requested)
        : undefined
      const { meta } =
        declared && requested
          ? resolveModelMetadata(requested, declared, this.opts.pricingOverrides)
          : { meta: undefined }
      return { decisions: [{ candidate, model: meta?.model ?? requested, ...(meta ? { meta } : {}) }] }
    }

    /**
     * Live BYO candidate ids (config-matched and env-backed), used to skip
     * unkeyed BYO candidates and promote keyed ones ahead of the shared pool.
     */
    const byokLive = new Set<string>()
    if (this.opts.byok) {
      for (const entry of this.opts.byok) {
        if (process.env[entry.apiKeyEnv]) byokLive.add(entry.provider)
      }
    }

    const basePool = this.opts.byok
      ? // A BYO candidate with no key in the env is skipped entirely.
        this.opts.candidates.filter((c) => !this.isByokDeclared(c.id) || byokLive.has(c.id))
      : this.opts.candidates
    const pool = filterByProviders(basePool, params.routingHints?.providers)

    const { params: tuned, event: tierEvent } = await this.applyAutoTier(params)
    const selected = this.applyCeiling(this.strategy.select({
      params: tuned,
      candidates: this.opts.health
        ? pool.filter((c) => this.opts.health!.isAvailable(c.id))
        : pool,
      attempt: 0,
      previousErrors: [],
      pricingOverrides: this.opts.pricingOverrides,
    }), tuned.routingHints?.maxTier)
    // Key-scoped restriction (A.3): applied to the SELECTED decisions — i.e.
    // AFTER the health filter has gated the pool the strategy ran on, and
    // downstream of any hard pin (the gateway refuses out-of-scope pins
    // before routing ever runs). An empty result refuses (NoCapableModel):
    // a scope never silently falls back to the full pool.
    const scoped = this.applyKeyScope(selected, tuned.routingHints?.keyScope)
    return {
      decisions: byokLive.size ? this.promoteByok(scoped, byokLive) : scoped,
      ...(tierEvent ? { tierEvent } : {}),
    }
  }

  /**
   * Remove decisions outside a key's allowed provider/model scope. Matching
   * is case-insensitive; scope lists are lowercase-normalized at mint, but
   * candidate ids and declared models are lowercased here too so pre-existing
   * mixed-case metadata still matches.
   */
  private applyKeyScope(
    decisions: RoutingDecision[],
    scope: { providers?: string[]; models?: string[] } | undefined,
  ): RoutingDecision[] {
    if (!scope) return decisions
    const providers = scope.providers?.length
      ? new Set(scope.providers.map((p) => p.trim().toLowerCase()))
      : undefined
    const models = scope.models?.length
      ? new Set(scope.models.map((m) => m.trim().toLowerCase()))
      : undefined
    if (!providers && !models) return decisions
    return decisions.filter((d) => {
      if (providers && !providers.has(d.candidate.id.trim().toLowerCase())) return false
      if (models && !models.has((d.model ?? '').trim().toLowerCase())) return false
      return true
    })
  }

  /**
   * Make a tier ceiling real. The tier check in selection is a floor, so
   * without this a frontier model can still be the first pick. Models at or
   * below the ceiling keep their order and go first; models above it follow as
   * fallback only. If nothing is at or below the ceiling the list is unchanged
   * (a request is never starved for lack of a cheaper tier).
   */
  private applyCeiling(decisions: RoutingDecision[], ceiling: ModelTier | undefined): RoutingDecision[] {
    if (!ceiling) return decisions
    const within: RoutingDecision[] = []
    const above: RoutingDecision[] = []
    for (const d of decisions) (d.meta && TIER_RANK[d.meta.tier] > TIER_RANK[ceiling] ? above : within).push(d)
    return [...within, ...above]
  }

  /** Whether `candidateId` is named by any `byok` entry (keyed or not). */
  private isByokDeclared(candidateId: string): boolean {
    return (this.opts.byok ?? []).some((b) => b.provider === candidateId)
  }

  /** Stable reorder: BYO decisions ahead of shared-pool ones, tagged `byok`. */
  private promoteByok(decisions: RoutingDecision[], live: Set<string>): RoutingDecision[] {
    const byokDecisions: RoutingDecision[] = []
    const shared: RoutingDecision[] = []
    for (const d of decisions) {
      if (live.has(d.candidate.id)) byokDecisions.push({ ...d, byok: true })
      else shared.push(d)
    }
    return [...byokDecisions, ...shared]
  }

  /**
   * Apply the per-request quality floor when `autoTier` is on and the caller
   * hasn't pinned a tier. Returns params unchanged otherwise. Async so the
   * inferrer may consult an external decision model (with its own fallback).
   */
  private async applyAutoTier(
    params: LLMChatParams,
  ): Promise<{ params: LLMChatParams; event?: TierDecidedEvent }> {
    if (params.routingHints?.noFallback && typeof this.opts.autoTier === 'function' && !(this.opts.autoTier as { supportsNoFallback?: boolean }).supportsNoFallback) throw new Error('Tier inferrer does not support bounded chat')
    if (params.routingHints?.tier) return { params } // explicit tier wins
    const hints0 = params.routingHints
    let tier: ModelTier | undefined
    let d: TierDecision | undefined
    if (this.opts.autoTier) {
      const raw: AutoTierResult =
        typeof this.opts.autoTier === 'function' ? await this.opts.autoTier(params) : inferTier(params)
      const dd = raw as TierDecision | undefined
      if (dd && typeof dd === 'object' && dd.tier !== undefined) {
        d = dd
        tier = dd.tier
      } else {
        tier = raw as ModelTier
      }
    }
    // Task-class policy (caller-declared). chat/lookup with Jev confidence under
    // CASCADE_CONFIDENCE start with a standard-tier CEILING; synthesize is capped
    // at standard and background at economy. An explicit client max_tier wins.
    // The ceiling is real, not just a clamp on the inferred floor: plan() puts
    // models above it behind every model at or below it, so they run only as
    // fallback after a failure or timeout, never as the first attempt.
    const ceiling = hints0?.maxTier ?? taskClassMaxTier(hints0?.taskClass, d?.confidence)
    if (tier === undefined && !hints0?.minTier && !ceiling) return { params }
    // Opt-in session hysteresis: never drop below the session's previous tier
    // (unless an explicit client maxTier forces a lower ceiling), preventing
    // standard -> economy -> standard thrash on short tool-less turns.
    const sessionFloor = hints0?.session?.previousTier
    const effectiveMinTier =
      hints0?.minTier && sessionFloor
        ? TIER_RANK[hints0.minTier] >= TIER_RANK[sessionFloor]
          ? hints0.minTier
          : sessionFloor
        : (hints0?.minTier ?? sessionFloor)
    // The emitted tier is the one routing actually uses; `decidedTier` keeps
    // the pre-clamp call.
    let finalTier = clampTier(tier, effectiveMinTier, ceiling)
    const event: TierDecidedEvent | undefined = d
      ? {
          type: 'tier_decided',
          tier: finalTier ?? d.tier,
          source: d.source,
          ...(finalTier !== undefined && finalTier !== d.tier ? { decidedTier: d.tier, clamped: true } : {}),
          ...(d.jevTier !== undefined ? { jevTier: d.jevTier } : {}),
          ...(d.structuralTier !== undefined ? { structuralTier: d.structuralTier } : {}),
          ...(d.confidence !== undefined ? { confidence: d.confidence } : {}),
          ...(d.needsReasoning !== undefined ? { needsReasoning: d.needsReasoning } : {}),
          ...(d.latencyMs !== undefined ? { latencyMs: d.latencyMs } : {}),
          ...(d.decidedBy !== undefined ? { decidedBy: d.decidedBy } : {}),
          ...(d.usage ? { usage: d.usage } : {}),
          ...(d.cached !== undefined ? { cached: d.cached } : {}),
          ...(d.escalated ? { escalated: true } : {}),
        }
      : finalTier !== undefined
        ? {
            type: 'tier_decided',
            tier: finalTier,
            source: 'structural',
            ...(tier !== undefined ? { structuralTier: tier } : {}),
            ...(tier !== undefined && finalTier !== tier ? { decidedTier: tier, clamped: true } : {}),
          }
        : undefined
    if (finalTier === undefined && !ceiling) return { params, ...(event ? { event } : {}) }
    return {
      params: {
        ...params,
        routingHints: { ...hints0, ...(finalTier !== undefined ? { tier: finalTier } : {}), ...(ceiling ? { maxTier: ceiling } : {}) },
      },
      ...(event ? { event } : {}),
    }
  }

  private emit(event: RouterEvent): void {
    this.opts.onEvent?.(event)
  }

  /** Whether to retry the same candidate: within the budget and the error is retryable. */
  private shouldRetry(retryAttempt: number, error: unknown): boolean {
    return (error as {code?: string})?.code !== 'ETIMEDOUT' && retryAttempt < (this.opts.retry?.maxRetries ?? 0) && isRetryable(error)
  }

  /** Emit a `retry` event and sleep the backoff (Retry-After-aware) before retrying. */
  private async delayRetry(
    decision: RoutingDecision,
    attempt: number,
    retryAttempt: number,
    error: unknown,
  ): Promise<void> {
    const delayMs = nextRetryDelayMs(retryAttempt, this.opts.retry ?? {}, error)
    this.emit({
      type: 'retry',
      candidateId: decision.candidate.id,
      model: decision.model,
      attempt,
      retryAttempt,
      delayMs,
      error,
    })
    await sleep(delayMs)
  }

  /** True when the request pinned a specific provider/model (vs. letting the router pick). */
  private isPinned(params: LLMChatParams): boolean {
    const pin = params.routingHints?.pin
    return Boolean(pin && (pin.model || pin.provider))
  }

  /** Resolve actual + baseline cost from real usage, emit `request_completed`, record telemetry. */
  private recordCompletion(
    decision: RoutingDecision,
    usage: UsageInfo | undefined,
    latencyMs: number,
    userId?: string,
    requestedModel?: string,
    pinned?: boolean,
    requestClass?: string,
  ): void {
    const meta =
      decision.meta ??
      (decision.model
        ? resolveModelMetadata(decision.model, undefined, this.opts.pricingOverrides).meta
        : undefined)
    const actualCostUsd = computeActualCostUsd(meta, usage)
    // BYO ("your key, your bill"): the caller pays the upstream directly, so
    // the gateway records $0 and flags the receipt as not debited.
    const byok = decision.byok === true
    const debitCostUsd = byok ? 0 : actualCostUsd

    // Baseline = the model the caller would otherwise have used: an explicit
    // `baselineModel` wins, else the model the request asked for (`params.model`).
    const baselineModelId = this.opts.baselineModel ?? requestedModel
    const baselineMeta = baselineModelId
      ? resolveModelMetadata(baselineModelId, undefined, this.opts.pricingOverrides).meta
      : undefined
    const baselineCostUsd = computeBaselineCostUsd(baselineMeta, usage)
    const actualDirectCostUsd = computeBaselineCostUsd(meta, usage)
    const routingSavingsUsd =
      baselineCostUsd !== undefined && actualDirectCostUsd !== undefined
        ? baselineCostUsd - actualDirectCostUsd
        : undefined
    const cachingSavingsUsd =
      actualDirectCostUsd !== undefined && actualCostUsd !== undefined
        ? actualDirectCostUsd - actualCostUsd
        : undefined
    const compressionSavingsUsd =
      routingSavingsUsd !== undefined && cachingSavingsUsd !== undefined ? 0 : undefined
    const savedUsd =
      routingSavingsUsd !== undefined && cachingSavingsUsd !== undefined
        ? routingSavingsUsd + cachingSavingsUsd + (compressionSavingsUsd ?? 0)
        : undefined
    const requestClassLabel = requestClass
    // Savings math presumes the gateway's metered cost; on a BYO rung the
    // caller's own upstream bill is outside our ledger, so claim nothing.
    const savings = byok
      ? {}
      : {
          routingSavingsUsd,
          cachingSavingsUsd,
          compressionSavingsUsd,
          savedUsd,
        }

    const priceVersion = meta?.priceVersion ?? CATALOG_PRICE_VERSION

    this.emit({
      type: 'request_completed',
      candidateId: decision.candidate.id,
      model: decision.model,
      usage,
      actualCostUsd: debitCostUsd,
      baselineCostUsd,
      ...savings,
      baselineModel: baselineModelId,
      requestClass: requestClassLabel,
      userId,
      latencyMs,
      pinned,
      priceVersion,
      ...(byok ? { billed: false } : {}),
    })
    this.opts.usageRecorder?.record({
      candidateId: decision.candidate.id,
      model: decision.model,
      usage,
      actualCostUsd: debitCostUsd,
      baselineCostUsd,
      ...savings,
      baselineModel: baselineModelId,
      requestClass: requestClassLabel,
      userId,
      latencyMs,
      at: Date.now(),
    })
  }
}

/**
 * The roadmap's promised convenience: try `primary`, fall back to `fallback`
 * on retryable errors (rate-limit / outage / model-deprecated). A thin wrapper
 * over `Router` + the `failover` strategy.
 */
export function withFailover(
  primary: ProviderCandidate,
  fallback: ProviderCandidate,
): Router {
  return new Router({
    candidates: [primary, fallback],
    strategy: failover([primary.id, fallback.id]),
  })
}

/** Keep only allowlisted candidates; an allowlist that matches nothing is ignored. */
export function filterByProviders<T extends { id: string }>(pool: T[], providers: string[] | undefined): T[] {
  if (!providers || providers.length === 0) return pool
  const allowed = new Set(providers.map((p) => p.toLowerCase()))
  const kept = pool.filter((c) => allowed.has(c.id.toLowerCase()))
  return kept.length > 0 ? kept : pool
}

/** Confidence below which a fast-class call starts a tier down (cascade). */
export const CASCADE_CONFIDENCE = 0.7

/** Per-task-class tier ceiling; undefined = no cap. */
export function taskClassMaxTier(taskClass: string | undefined, confidence: number | undefined): ModelTier | undefined {
  switch (taskClass) {
    case 'background': return 'economy'
    case 'synthesize': return 'standard'
    // Generative-UI / build-something-new turns are code generation: no
    // existing comp to reuse, the model authors the page/component itself.
    case 'create': return 'frontier'
    case 'chat':
    case 'lookup':
      return confidence !== undefined && confidence < CASCADE_CONFIDENCE ? 'standard' : undefined
    default: return undefined
  }
}

/** Clamp a tier into [min, max]; an undefined tier takes the floor. */
export function clampTier(
  tier: ModelTier | undefined,
  min: ModelTier | undefined,
  max: ModelTier | undefined,
): ModelTier | undefined {
  let t = tier ?? min
  if (t === undefined) return undefined
  if (min && TIER_RANK[t] < TIER_RANK[min]) t = min
  if (max && TIER_RANK[t] > TIER_RANK[max]) t = max
  return t
}
