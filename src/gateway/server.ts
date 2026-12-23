import { scopeForEndpoint } from './owner-keys.js'
import { AsyncLocalStorage } from 'node:async_hooks'
import { randomBytes } from 'node:crypto'
import { Hono } from 'hono'
import type { Context } from 'hono'
import { cors } from 'hono/cors'
import { streamSSE } from 'hono/streaming'
import { Router } from '../router/router.js'
import { NoCapableModelError } from '../router/errors.js'
import {
  RoutePreviewLimiter,
  DEFAULT_ROUTE_PREVIEW_PER_MINUTE,
  estimateRoute,
  newRouteId,
  routeHeaders,
} from './route-preview.js'
import type { Account } from './keys.js'
import type { RouterEvent } from '../router/router.js'
import {
  openAIRequestToChatParams,
  llmResponseToOpenAICompletion,
  createChunkEncoder,
  toOpenAIError,
} from '../openai-compat/index.js'
import type { OpenAIChatRequest, OpenAIErrorBody } from '../openai-compat/index.js'
import {
  anthropicRequestToChatParams,
  llmResponseToAnthropicMessage,
  createAnthropicSSEEncoder,
  estimateInputTokens,
  toAnthropicError,
} from '../anthropic-compat/index.js'
import type { AnthropicChatRequest } from '../anthropic-compat/index.js'
import { TENDER_DEFAULTS } from '../tender/types.js'
import type { LLMChatParams, LLMStreamEvent, VideoQueueParams, VideoRetrieveParams, VideoCompleteParams, VideoGenerateParams } from '../types.js'
import { resolveAuth, bearerToken } from './auth.js'
import type { AuthResult } from './auth.js'
import { resolveModelList, type GatewayConfig, type GuardrailResult } from './config.js'
import type { DecisionQuestion } from '../decisions/types.js'
import { buildChallenge, verifyX402Payment, atomicFor, usdcMintFor } from './x402.js'
import {
  buildMppChallenge,
  formatMppReceipt,
  hasMppPaymentScheme,
  parseMppCredentialFromHeaders,
  resolveMppRealm,
  resolveMppSecret,
  mppChargeConfig,
  verifyMppCredentialForX402,
} from './mpp.js'
import { encodePaymentRequiredHeader, encodePaymentResponseHeader } from '@x402/core/http'
import { caip2For } from './x402-upto.js'
import { createWalletKeyIssuer, MemoryNonceRegistry, newWalletNonce, walletKeyCeilingFromEnv } from './keys-wallet.js'
import { topupRoute } from './topup.js'
import {
  ConsumedDrawdowns,
  balanceAccountOf,
  debitRequest,
  insufficientBalanceBody,
  knownPaidModel,
} from './drawdown.js'
import type { CreditStore } from '../tender/credit-store.js'
import { overProjectCap, projectCapErrorBody, recordProjectSpend } from './project-caps.js'
import { connectionReserve, connectionSettle, connectionRelease, type ConnectionHold } from './connection-budget.js'
import {
  buildUptoChallenge,
  verifyUptoOpen,
  settleUpto,
  ceilingAtomic,
  perTokenAtomic,
} from './x402-upto.js'
import type { UptoVerified, UptoSettlement } from './x402-upto.js'
import { handleChannelClose } from './channel-close.js'
import { classifyOutcome } from '../router/outcome.js'
import {
  isRequestLookupOperator,
  RequestRecordRing,
  toLookupResponse,
} from './requests.js'
import { CATALOG_PRICE_VERSION, SOURCED_CLOUD_MODELS } from '../catalog/models.js'
import { isCapable } from '../router/capabilities.js'
import { resolveModelMetadata } from '../router/pricing.js'
import { estimateCostUsd } from '../router/strategy.js'
import {
  RATE_WINDOW_MS,
  evaluateRateCap,
  evaluateSpendPause,
  keyScopeViolationBody,
  pinHintsPreservingKeyScope,
} from './billable-gates.js'
export { RATE_WINDOW_MS } from './billable-gates.js'
import type { RoutingHints } from '../types.js'
import {
  anchorFromRoute,
  anchorToHints,
  type ConversationAnchorStore,
} from './anchor.js'
import {
  MemorySessionPinStore,
  resolveSessionId,
  sessionScopeKey,
  sessionStateToHints,
  type ModelChangeReason,
  type SessionPinStore,
  type SessionState,
} from './session-pin.js'
import { TIER_RANK, type ModelTier } from '../router/candidates.js'
import { estimateInputTokens as estimateChatInputTokens } from '../router/estimate.js'

/** The request's x402 payment credential: `PAYMENT-SIGNATURE` (x402 v2) or
 *  `X-PAYMENT` (v1, the `exact` scheme's createPayingFetch). */
function paymentHeaderOf(c: Context): string | undefined {
  return c.req.header('payment-signature') ?? c.req.header('x-payment')
}

/**
 * Honor an explicitly requested model: when the request names a model the
 * deployment declares — and that model is actually capable of the request —
 * pin routing to the candidate that owns it, so the caller gets exactly that
 * model. `auto` (or an unknown id) falls through to strategy routing
 * (cost-optimized, optionally with an auto-tier floor), and an explicit model
 * that can't serve the request (e.g. tools against a non-tools model) also
 * falls through, preserving the no-capable-model 400 contract.
 */
function explicitModelHints(
  config: GatewayConfig,
  model: string | undefined,
  params: LLMChatParams,
): RoutingHints | undefined {
  if (!model) return undefined
  const requested = model.trim().toLowerCase()
  if (!requested || requested === 'auto' || requested === 'shipyard-auto') return undefined
  for (const candidate of config.candidates) {
    for (const declared of candidate.models ?? []) {
      if (declared.model.toLowerCase() === requested) {
        const pinHint: RoutingHints = { pin: { provider: candidate.id, model: declared.model } }
        return isCapable(declared, pinHint, params) ? pinHint : undefined
      }
    }
  }
  return undefined
}

// A disabled preview or unsupported input must not silently become a paid auto request.
const strictChatIds = new Set(SOURCED_CLOUD_MODELS
  .filter(row => row.route === 'subquadratic' || row.route === 'venice')
  .map(row => row.id))

function unavailableChatPin(model: string | undefined, params: LLMChatParams): boolean {
  return !!model && strictChatIds.has(model.trim().toLowerCase()) && !params.routingHints?.pin
}

/**
 * Estimated billable cost of an incoming request from its requested model's
 * declared pricing (the same input-token heuristic and default output cap the
 * router's cost ranking uses). Returns null when the cost can't be estimated:
 * `auto` routing, an unknown model, or an unpriced model.
 *
 * FAIL-OPEN CONTRACT (rate cap only): callers must treat null as "cannot
 * refuse" on the rate cap — an estimate failure never becomes a refusal, and
 * an estimate of $0 never refuses either (a $0 bill is never blocked).
 * The PAUSE gate uses the other half of the contract (see billable-gates.ts):
 * it fails CLOSED, blocking null estimates.
 */
export function estimateBillableCostUsd(config: GatewayConfig, body: OpenAIChatRequest): number | null {
  try {
    const requested = body?.model?.trim().toLowerCase()
    if (!requested || requested === 'auto' || requested === 'shipyard-auto') return null
    return estimateBillableCostForParams(config, requested, openAIRequestToChatParams(body))
  } catch {
    return null
  }
}

/**
 * Params-based core of {@link estimateBillableCostUsd} — the Anthropic
 * surface estimates from its OWN request conversion
 * (`anthropicRequestToChatParams`), both surfaces share this ONE
 * implementation so the surfaces' estimates cannot drift.
 */
export function estimateBillableCostForParams(
  config: GatewayConfig,
  requested: string | undefined,
  params: LLMChatParams,
): number | null {
  try {
    const model = requested?.trim().toLowerCase()
    if (!model || model === 'auto' || model === 'shipyard-auto') return null
    for (const candidate of config.candidates) {
      for (const declared of candidate.models ?? []) {
        if (declared.model.toLowerCase() !== model) continue
        const { meta, priced } = resolveModelMetadata(model, declared, config.pricingOverrides)
        if (!priced || !meta) return null
        if (!Number.isFinite(meta.inputCostPerMTok) || !Number.isFinite(meta.outputCostPerMTok)) return null
        return estimateCostUsd(meta, params)
      }
    }
    return null
  } catch {
    return null
  }
}

const TIERS = new Set(['economy', 'standard', 'frontier'])

/**
 * The given account's key scope as routing hints ({@link RoutingHints.keyScope}),
 * or undefined when the key is unrestricted (no mint-time allow-lists). Lists
 * are already lowercase-normalized at mint; passed through verbatim.
 */
export function keyScopeHintsOf(
  account: Pick<Account, 'allowedProviders' | 'allowedModels'> | undefined,
): { providers?: string[]; models?: string[] } | undefined {
  if (!account?.allowedProviders?.length && !account?.allowedModels?.length) return undefined
  return {
    ...(account.allowedProviders?.length ? { providers: account.allowedProviders } : {}),
    ...(account.allowedModels?.length ? { models: account.allowedModels } : {}),
  }
}

/**
 * Key-scope pre-flight: an explicitly requested model served by a candidate
 * OUTSIDE the key's allowed scope — or a scope that matches NOTHING this
 * deployment declares — must be refused BEFORE any upstream attempt
 * (outcome rejected_pre_flight, cost 0; never a failover, never a 402).
 * Returns the refusal detail, or undefined when the request may proceed.
 *
 * `auto` requests are NOT refused here unless the scope matches nothing at
 * all: selection runs inside the scope via the router's keyScope filter, and
 * an empty intersection there throws NoCapableModel (the ordinary contract).
 */
export function keyScopeViolation(
  config: GatewayConfig,
  account: Account | undefined,
  body: { model?: string },
): { allowedProviders?: string[]; allowedModels?: string[] } | undefined {
  const scope = keyScopeHintsOf(account)
  if (!scope) return undefined
  const allowedById = new Set(
    (scope.providers ?? []).map((p) => p.trim().toLowerCase()),
  )
  const allowedModel = new Set((scope.models ?? []).map((m) => m.trim().toLowerCase()))

  const requested = body?.model?.trim().toLowerCase()
  if (requested && requested !== 'auto' && requested !== 'shipyard-auto') {
    if (allowedModel.size > 0 && !allowedModel.has(requested)) return { ...(scope.providers?.length ? { allowedProviders: scope.providers } : {}), allowedModels: scope.models }
    if (allowedById.size > 0) {
      const owner = config.candidates.find((c) =>
        (c.models ?? []).some((m) => m.model.trim().toLowerCase() === requested),
      )
      if (owner && !allowedById.has(owner.id.trim().toLowerCase())) {
        return { allowedProviders: scope.providers, ...(scope.models?.length ? { allowedModels: scope.models } : {}) }
      }
    }
    // A pinned model that's in scope can't produce an empty scoped pool.
    return undefined
  }

  // Auto request: refuse only when the scope matches NOTHING the deployment
  // declares (the router would otherwise throw a generic NoCapableModel with
  // no hint of WHY). A partial overlap proceeds — selection stays in scope.
  const anyCandidate = config.candidates.some((c) => {
    const providerOk = allowedById.size === 0 || allowedById.has(c.id.trim().toLowerCase())
    const modelOk =
      allowedModel.size === 0 ||
      (c.models ?? []).some((m) => allowedModel.has(m.model.trim().toLowerCase()))
    return providerOk && modelOk
  })
  if (!anyCandidate) {
    return {
      ...(scope.providers?.length ? { allowedProviders: scope.providers } : {}),
      ...(scope.models?.length ? { allowedModels: scope.models } : {}),
    }
  }
  return undefined
}

/**
 * Client routing preferences for `auto` requests: `shipyard.providers`
 * (candidate allowlist), `shipyard.min_tier` / `shipyard.max_tier` (clamp the
 * auto-tier decision). Unknown values are ignored, never an error.
 */
export function clientRoutingHints(prefs: unknown): RoutingHints | undefined {
  if (!prefs || typeof prefs !== 'object') return undefined
  const p = prefs as {
    providers?: unknown
    exclude_families?: unknown
    min_tier?: unknown
    max_tier?: unknown
    attempt_timeout_ms?: unknown
    no_fallback?: unknown
  }
  const hints: RoutingHints = {}
  if (p.no_fallback === true) hints.noFallback = true
  if (Array.isArray(p.providers)) {
    const providers = p.providers.filter((x): x is string => typeof x === 'string' && x.trim() !== '').map((x) => x.trim())
    if (providers.length) hints.providers = providers
  }
  if (Array.isArray(p.exclude_families)) {
    const families = p.exclude_families
      .filter((x): x is string => typeof x === 'string' && x.trim() !== '')
      .map((x) => x.trim().toLowerCase())
    if (families.length) hints.excludeFamilies = families
  }
  if (typeof p.attempt_timeout_ms === 'number' && Number.isFinite(p.attempt_timeout_ms) && p.attempt_timeout_ms >= 1000 && p.attempt_timeout_ms <= 60000) hints.attemptTimeoutMs = Math.floor(p.attempt_timeout_ms)
  if (typeof p.min_tier === 'string' && TIERS.has(p.min_tier)) hints.minTier = p.min_tier as RoutingHints['minTier']
  if (typeof p.max_tier === 'string' && TIERS.has(p.max_tier)) hints.maxTier = p.max_tier as RoutingHints['maxTier']
  return Object.keys(hints).length ? hints : undefined
}

const TASK_CLASS_BUDGET_MS: Record<string, number> = { chat: 4000, lookup: 12000, synthesize: 12000, research: 40000, create: 60000 }

/**
 * Task hints a client sends as headers (Dinghy: `x-dinghy-task-class`,
 * `x-dinghy-latency-budget-ms`). The class steers the tier policy; the budget
 * bounds each attempt (about 1.5x, inside the 1s-60s attempt bound) so a slow
 * model fails over instead of eating the whole turn. Unknown values ignored.
 */
export function taskHeaderHints(get: (name: string) => string | undefined | null): RoutingHints | undefined {
  const cls = (get('x-dinghy-task-class') ?? '').trim().toLowerCase()
  const hints: RoutingHints = {}
  if (cls in TASK_CLASS_BUDGET_MS || cls === 'background') hints.taskClass = cls
  const budget = Number.parseInt(get('x-dinghy-latency-budget-ms') ?? '', 10)
  if (Number.isFinite(budget) && budget > 0) hints.attemptTimeoutMs = Math.min(60000, Math.max(1000, Math.round(budget * 1.5)))
  return Object.keys(hints).length ? hints : undefined
}

/**
 * Soft-preference hint from the conversation anchor: ask the router to prefer
 * the candidate/model that served this account's last request. Returns
 * undefined when there's no anchor store, no identified account, or no fresh
 * anchor. Only applies to `auto` routing — an explicitly named model is a hard
 * statement and is never overridden by continuity.
 */
async function anchorPreference(
  store: ConversationAnchorStore | undefined,
  account: { userId?: string; label?: string } | undefined,
  configuredIds: string[],
): Promise<RoutingHints | undefined> {
  if (!store || !account?.userId) return undefined
  const anchor = await store.get(account.userId).catch(() => undefined)
  return anchorToHints(anchor, configuredIds)
}

/** Record a successful route into the anchor (model continuity + top-up resume). */
async function recordAnchor(
  store: ConversationAnchorStore | undefined,
  account: Account | undefined,
  ctx: RequestContext,
): Promise<void> {
  if (!store || !account?.userId || !ctx.provider) return
  const anchor = anchorFromRoute({
    provider: ctx.provider,
    model: ctx.model,
    tier: ctx.routing?.tier as 'economy' | 'standard' | 'frontier' | undefined,
  })
  if (anchor) await store.set(account.userId, anchor).catch(() => {})
}

function classifyModelChangeReason(
  prev: SessionState | undefined,
  ctx: RequestContext,
  keyScope?: { providers?: string[]; models?: string[] },
): ModelChangeReason | undefined {
  if (!prev || !ctx.provider || !ctx.model) return undefined
  if (prev.provider === ctx.provider && prev.model === ctx.model) return undefined
  if (ctx.failover) return 'failover'
  if (
    keyScope &&
    ((keyScope.providers && !keyScope.providers.includes(prev.provider)) ||
      (keyScope.models && !keyScope.models.includes(prev.model)))
  ) {
    return 'scope_restricted'
  }
  const currentTier = ctx.routing?.tier as ModelTier | undefined
  if (currentTier && TIER_RANK[currentTier] > TIER_RANK[prev.tier]) {
    return 'tier_escalation'
  }
  return 'capability_required'
}

async function applySessionHints(
  store: SessionPinStore | undefined,
  owner: string,
  sessionId: string | undefined,
  params: LLMChatParams,
): Promise<SessionState | undefined> {
  if (!store || !sessionId || params.routingHints?.pin) return undefined
  const prev = await store.get(sessionScopeKey(owner, sessionId)).catch(() => undefined)
  const hints = sessionStateToHints(prev, sessionId)
  params.routingHints = {
    ...params.routingHints,
    ...(hints.prefer ? { prefer: hints.prefer } : {}),
    session: hints.session,
  }
  return prev
}

async function recordSessionState(
  store: SessionPinStore | undefined,
  owner: string,
  sessionId: string | undefined,
  prev: SessionState | undefined,
  params: LLMChatParams,
  ctx: RequestContext,
  usage?: { inputTokens: number; outputTokens: number; cacheReadTokens?: number; cacheWriteTokens?: number },
): Promise<{
  id: string
  pinned: boolean
  changedReason?: ModelChangeReason
  previousModel?: string
  previousProvider?: string
} | undefined> {
  if (!store || !sessionId || !ctx.provider || !ctx.model) return undefined
  const changedReason = classifyModelChangeReason(prev, ctx, params.routingHints?.keyScope)
  const resolvedTier: ModelTier =
    (ctx.routing?.tier as ModelTier | undefined) ?? prev?.tier ?? 'economy'
  const effectiveTier: ModelTier =
    prev && TIER_RANK[prev.tier] > TIER_RANK[resolvedTier] ? prev.tier : resolvedTier
  const estPrompt = estimateChatInputTokens(params)
  const promptTotal = usage
    ? usage.inputTokens + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0)
    : estPrompt
  const outTok = usage?.outputTokens ?? 0
  await store
    .set(sessionScopeKey(owner, sessionId), {
      sessionId,
      provider: ctx.provider,
      model: ctx.model,
      tier: effectiveTier,
      cachedTokens: promptTotal + outTok,
      updatedAt: Date.now(),
    })
    .catch(() => {})
  return {
    id: sessionId,
    pinned: prev !== undefined && !changedReason,
    ...(changedReason ? { changedReason } : {}),
    ...(changedReason && prev ? { previousModel: prev.model, previousProvider: prev.provider } : {}),
  }
}

/**
 * Routing params for a chat-shaped body — the ONE place a request becomes
 * routing hints + account metadata. `/v1/chat/completions` and `/v1/route`
 * both call this, so the route preview cannot drift from what chat selects.
 */
export async function buildRoutingParams(
  config: GatewayConfig,
  body: OpenAIChatRequest,
  header: (name: string) => string | undefined,
  account: Account | undefined,
): Promise<LLMChatParams> {
  const params = openAIRequestToChatParams(body)
  // KEY SCOPE (A.3) rides routing hints BEFORE explicit hints are considered:
  // the router filters the selection pool inside the scope, and a pinned
  // model outside the scope is refused upstream of routing (the caller checks
  // keyScopeViolation first). "Wire explicitModelHints AFTER scope filtering."
  const keyScope = keyScopeHintsOf(account)
  if (keyScope) params.routingHints = { ...params.routingHints, keyScope }
  // The enum-validated Dinghy task class (taskHeaderHints drops unknown
  // values) — used for routing steering AND recorded as `requestClass` on the
  // completion event so usage rollups surface a real label, never raw input.
  const task = taskHeaderHints(header)
  const taskClass = task?.taskClass
  // An explicitly named catalog model is honored exactly; `auto` (or unset)
  // routes by strategy with the auto-tier quality floor. The pin MERGES over
  // the existing hints while PRESERVING keyScope (pinHintsPreservingKeyScope):
  // the pre-flight keyScopeViolation refusal is the first line of defense for
  // out-of-scope pins; keeping keyScope in the hints keeps the router's scope
  // filter armed as defense-in-depth even if that refusal ever misses.
  const explicitHints = explicitModelHints(config, body.model, params)
  if (explicitHints) {
    params.routingHints = pinHintsPreservingKeyScope(params.routingHints, explicitHints)
  }
  else {
    const prefs = clientRoutingHints(body.shipyard)
    // Body prefs win over header hints (explicit beats inferred).
    if (prefs || task) params.routingHints = { ...params.routingHints, ...task, ...prefs }
    // Conversation anchor: prefer the candidate that served this account's
    // last request (auto only — an explicit model is a hard statement).
    const anchor = await anchorPreference(
      config.conversationAnchor,
      account,
      config.candidates.map((cd) => cd.id),
    )
    if (anchor) params.routingHints = { ...params.routingHints, ...anchor }
  }
  if (body.shipyard?.no_fallback === true) params.routingHints = { ...params.routingHints, noFallback: true }
  // A tenant/project-scoped key attributes the request to its account — so
  // the caller's traffic ties to the right tenant, project, and wallet.
  if (account) {
    params.metadata = {
      ...(params.metadata ?? {}),
      userId: account.projectId ?? account.userId,
      tenantId: account.tenantId,
      projectId: account.projectId,
      apiKeyId: account.userId,
      apiKeyLabel: account.label,
    }
  }
  // Usage attribution: the validated task class rides in metadata so the
  // router stamps it on `request_completed` (`requestClass`) — the hub's
  // per-surface rollup then buckets real traffic as research/chat/… instead
  // of 'unknown'. Set independently of account presence: anonymous traffic
  // rolls up too (its scoping key is simply absent).
  if (taskClass) {
    params.metadata = { ...(params.metadata ?? {}), requestClass: taskClass }
  }
  return params
}

/** Auth outcome extended with a pending `upto` settlement or settled receipt headers. */
interface AuthOutcome extends AuthResult {
  /** Present when a keyless request paid via x402 `upto` — the caller settles
   *  it after serving, from metered usage. */
  upto?: UptoVerified
  /** An exact transfer has already funded this request. Never debit credits too. */
  prepaid?: true
}

// Both OpenAI wire formats share scope checks, billing and settlement.
function responsesBody(raw: Record<string, unknown>): OpenAIChatRequest {
  if (raw.stream || raw.tools || raw.previous_response_id) throw new Error('Unsupported Responses option')
  const messages: OpenAIChatRequest['messages'] = []
  if (typeof raw.instructions === 'string') messages.push({role:'system',content:raw.instructions})
  const input = Array.isArray(raw.input) ? raw.input : [raw.input]
  if (!input.length) throw new Error('Missing input')
  for (const item of input) {
    const role = typeof item === 'string' ? 'user' : item?.role ?? 'user'
    const content = typeof item === 'string' ? item : item?.content
    if (!['user','system','assistant','developer'].includes(role) || typeof content !== 'string' || !content.trim()) throw new Error('Invalid input')
    messages.push({role,content})
  }
  return {
    model: typeof raw.model === 'string' ? raw.model : 'auto', messages,
    ...(typeof raw.max_output_tokens === 'number' ? {max_tokens:raw.max_output_tokens} : {}),
    ...(raw.shipyard ? {shipyard:raw.shipyard as OpenAIChatRequest['shipyard']} : {}),
  }
}

function hasProof(c: Context): boolean {
  return paymentHeaderOf(c) !== undefined || c.req.header('payment-authorization') !== undefined ||
    hasMppPaymentScheme(c.req.header('authorization'))
}

async function authOrPayment(config: GatewayConfig, c: Context, authHeader = c.req.header('authorization')): Promise<AuthOutcome | Response> {
  const resource = c.req.path
  const requestUrl = c.req.url
  let paymentHeader = paymentHeaderOf(c)
  const parsed = parseMppCredentialFromHeaders({ authorization: authHeader, paymentAuthorization: c.req.header('payment-authorization') })
  if ((parsed.present && (paymentHeader !== undefined || c.req.header('x-api-key') !== undefined ||
        (authHeader && c.req.header('payment-authorization') !== undefined))) ||
      (c.req.header('payment-signature') !== undefined && c.req.header('x-payment') !== undefined)) {
    return errorJson(c, 400, 'Send only one payment credential', 'invalid_request_error')
  }
  if (!parsed.present) {
    const auth = await resolveAuth(config, authHeader)
    // Empty key lists disable auth only on gateways without billing.
    if (!config.x402 || (auth.ok && (auth.account || config.apiKeys?.length))) return auth
  }
  const base = config.x402
  if (!base) return { ok: false }
  const offer = resource === '/v1/decisions' ? undefined : mppChargeConfig(base)
  const optedIn = base.scheme === 'upto' && c.req.header('accept-payment')?.trim().toLowerCase() === 'solana/charge'
  if (optedIn && (!offer || paymentHeader !== undefined)) {
    return errorJson(c, 400, 'Unsupported payment selection', 'invalid_request_error')
  }
  const x402 = optedIn && offer ? offer : base
  const secretKey = offer && x402.scheme !== 'upto' ? resolveMppSecret(offer) : undefined
  if (parsed.present && !secretKey) return errorJson(c, 400, 'MPP is disabled for this route', 'invalid_request_error')

  const exactPaymentRequiredHeader = () =>
    encodePaymentRequiredHeader({
      x402Version: 2,
      resource: { url: requestUrl ?? resource },
      accepts: [
        {
          scheme: 'exact',
          network: caip2For(x402.network) as import('@x402/core/types').Network,
          asset: usdcMintFor(x402),
          amount: atomicFor(x402),
          payTo: x402.treasury,
          maxTimeoutSeconds: 300,
          extra: {},
        },
      ],
    })

  if (x402.scheme === 'upto') {
    const ceiling = ceilingAtomic(x402.priceUsdc)
    const url = requestUrl ?? resource
    const challenge = () =>
      buildUptoChallenge(x402, url, ceiling).then((ch) =>
        Response.json({ ...ch.body, ...paymentRequiredBody() }, {
          status: 402,
          headers: {
            'payment-required': ch.paymentRequiredHeader,

            'x-402-challenge': 'solana-usdc-upto',
            'cache-control': 'no-store',
          },
        }),
      )
    if (!paymentHeader) return await challenge()
    try {
      const verified = await verifyUptoOpen(x402, paymentHeader, ceiling)
      return {
        ok: true,
        account: {
          userId: verified.payer || 'x402-payer',
          wallet: verified.payer,
          label: 'x402-upto',
          status: 'active',
          createdAt: Date.now(),
        },
        upto: verified,
      }
    } catch (err) {
      const message = err instanceof Error && err.message ? err.message : JSON.stringify(String(err))
      const ch = await buildUptoChallenge(x402, url, ceiling)
      return Response.json({ ...ch.body, ...paymentRequiredBody(message) }, {
        status: 402,
        headers: {
          'payment-required': ch.paymentRequiredHeader,

          'x-402-error': message,
          'cache-control': 'no-store',
        },
      })
    }
  }

  const challenge = (message?: string) => Response.json({
    ...(optedIn ? {} : buildChallenge(x402, resource)),
    ...paymentRequiredBody(message ?? (optedIn ? 'Payment required. Use the Solana charge in WWW-Authenticate.' : undefined)),
  }, {
    status: 402,
    headers: {
      ...(optedIn ? {} : { 'payment-required': exactPaymentRequiredHeader(), 'x-402-challenge': 'solana-usdc' }),
      'cache-control': 'no-store',
      ...(secretKey ? {'www-authenticate': buildMppChallenge(x402, {resource, requestUrl, secretKey}).header} : {}),
      ...(message ? {'x-402-error': message} : {}),
    },
  })
  let challengeId: string | undefined
  if (parsed.present) {
    if (!parsed.ok) return challenge(parsed.error)
    const checked = verifyMppCredentialForX402(x402, parsed.credential, {
      expectedRealm: resolveMppRealm(requestUrl), resource, secretKey,
    })
    if (!checked.ok) return challenge(checked.error)
    challengeId = parsed.credential.challenge.id
    paymentHeader = checked.x402ProofHeader
  }
  if (!paymentHeader) return challenge()
  const result = await verifyX402Payment(x402, paymentHeader)
  if (!result.ok) {
    if (result.failure === 'consumed') return c.json({ error: 'Payment already consumed' }, 409)
    if (result.failure === 'unavailable') return c.json({ error: 'Check payment status before retrying' }, 503)
    return challenge('Payment verification failed')
  }

  const x402Resp = encodePaymentResponseHeader({
    amount: atomicFor(x402),
    network: caip2For(x402.network) as import('@x402/core/types').Network,
    payer: result.payer ?? 'x402-payer',
    success: true,
    transaction: result.signature ?? '',
  })

  // Preserve the receipt even when a later gate, provider or accounting hook fails.
  c.header('Cache-Control', 'private, no-store')
  c.header('x-payment-response', x402Resp)
  c.header('payment-response', x402Resp)
  if (challengeId) c.header('Payment-Receipt', formatMppReceipt({ reference: result.signature!, challengeId }))
  config.onX402Payment?.({
    payer: result.payer,
    signature: result.signature!,
    amountUsdc: result.amountUsdc ?? 0,
  })
  return {
    ok: true,
    account: {
      userId: result.payer ?? 'x402-payer',
      wallet: result.payer,
      label: 'x402',
      status: 'active',
      createdAt: Date.now(),
    },
    prepaid: true,
  }
}

/**
 * Settle a metered `upto` request after serving: tokens × per-token price,
 * clamped to the ceiling, refunded remainder. Best-effort — a settle failure
 * after a served response is logged (the escrowed channel refunds the payer
 * via its withdraw path on close); never blocks the response.
 */
async function settleUptoSafe(
  config: GatewayConfig,
  verified: UptoVerified,
  baseUnits: bigint,
): Promise<UptoSettlement | undefined> {
  try {
    const settlement = await settleUpto(config.x402!, verified, baseUnits)
    config.onX402Payment?.({
      payer: verified.payer,
      signature: settlement.transaction,
      amountUsdc: Number(settlement.amountBaseUnits) / 1e6,
    })
    return settlement
  } catch (err) {
    console.warn(
      `[shipyard-gateway] upto settle failed (channel refunds via withdraw): ${
        err instanceof Error ? err.message : String(err)
      }`,
    )
    return undefined
  }
}

/** Metered charge for a completed request: tokens when the upstream reports
 *  usage, else a chars/4 estimate. Minimum one token. */
function uptoCharge(x402: NonNullable<GatewayConfig['x402']>, tokens: number | undefined, contentChars: number): bigint {
  const t = tokens ?? Math.max(1, Math.ceil(contentChars / 4))
  return BigInt(Math.max(1, t)) * perTokenAtomic(x402.perTokenUsdc ?? 0)
}

interface RequestContext {
  /** Request id, used to join tier decisions with guardrail outcomes. */
  id?: string
  model?: string
  provider?: string
  /** Cost the request billied per provider metadata (actualCostUsd). */
  costUsd?: number
  /** Catalog price version governing billing for this request. */
  priceVersion?: string
  /** Tokens reported by the upstream on `request_completed`. */
  usage?: { inputTokens: number; outputTokens: number }
  /** How many provider candidates were attempted (route_selected attempts + 1). */
  attempted?: number
  /** The upstream stream finished normally (done event / request_completed). */
  completed?: boolean
  /** Failover receipt for this request, set when a provider failed over. */
  failover?: { from: string; to?: string; reason: string }
  /** False when the serving rung was a BYO (own-key) candidate — not debited. */
  billed?: boolean
  routing?: {
    /** True when a client min/max tier changed the judgment; decidedTier is the pre-clamp call. */
    clamped?: boolean
    decidedTier?: string
    tier: string
    source: 'jev' | 'structural'
    jevTier?: string
    structuralTier?: string
    confidence?: number
    needsReasoning?: number
    /** True when a low-confidence judgment was escalated one tier (fail-up). */
    escalated?: boolean
    latencyMs?: number
    decidedBy?: string
    usage?: { inputTokens: number; outputTokens: number }
  }
}

const als = new AsyncLocalStorage<RequestContext>()

function capture(ctx: RequestContext, event: RouterEvent): void {
  if (event.type === 'route_selected') {
    ctx.provider = event.candidateId
    ctx.attempted = event.attempt + 1
    if (event.model) ctx.model = event.model
    // A route_selected after a failover event is the rung we landed on.
    if (ctx.failover && !ctx.failover.to) ctx.failover.to = event.candidateId
  } else if (event.type === 'request_completed') {
    ctx.provider = event.candidateId
    ctx.completed = true
    if (event.model) ctx.model = event.model
    ctx.costUsd = event.actualCostUsd
    if (event.priceVersion) ctx.priceVersion = event.priceVersion
    if (event.usage) ctx.usage = event.usage
    if (event.billed !== undefined) ctx.billed = event.billed
  } else if (event.type === 'failover') {
    // Record the receipt; the `to` rung is filled in by the next
    // route_selected (the candidate the failover loop lands on).
    if (!ctx.failover) {
      ctx.failover = { from: event.candidateId, reason: classifyFailoverReason(event.error) }
    }
  } else if (event.type === 'tier_decided') {
    ctx.routing = {
      tier: event.tier,
      source: event.source,
      ...(event.clamped ? { clamped: true, decidedTier: event.decidedTier } : {}),
      ...(event.jevTier !== undefined ? { jevTier: event.jevTier } : {}),
      ...(event.structuralTier !== undefined ? { structuralTier: event.structuralTier } : {}),
      ...(event.confidence !== undefined ? { confidence: event.confidence } : {}),
      ...(event.needsReasoning !== undefined ? { needsReasoning: event.needsReasoning } : {}),
      ...(event.escalated ? { escalated: true } : {}),
      ...(event.latencyMs !== undefined ? { latencyMs: event.latencyMs } : {}),
      ...(event.decidedBy !== undefined ? { decidedBy: event.decidedBy } : {}),
      ...(event.usage ? { usage: event.usage } : {}),
    }
  }
}

/**
 * Human-stable reason code for a failover receipt: rate_limited (429/429-like),
 * provider_error (5xx / unknown retryable), context_overflow (window fit).
 */
function classifyFailoverReason(error: unknown): string {
  const e = error as { status?: number; message?: string } | null
  if (e && typeof e === 'object') {
    if ((e as {code?: string}).code === 'ETIMEDOUT') return 'provider_timeout'
    if (e.status === 429 || /rate.?limit|429/i.test(e.message ?? '')) return 'rate_limited'
    if (e.status === 400 && /context|token limit|too long/i.test(e.message ?? '')) {
      return 'context_overflow'
    }
    if (e.status !== undefined && e.status >= 500) return 'provider_error'
  }
  return 'provider_error'
}

function requestId(): string {
  return `chatcmpl-${randomBytes(12).toString('hex')}`
}

/**
 * The identity a retained request record belongs to — the lookup route's
 * ownership key. A per-user account owns via its `userId`; a static bearer
 * via the raw token, so one static key can never read another's records.
 */
function recordOwner(auth: AuthResult, authHeader: string | undefined): string {
  if (auth.account) return `acct:${auth.account.userId}`
  if (hasMppPaymentScheme(authHeader)) return 'anon'
  const token = bearerToken(authHeader)
  return token ? `key:${token}` : 'anon'
}

/**
 * Retain a completed request's metadata on the lookup ring (B.1). The
 * parameters are exactly the ZDR allow-list — prompt/completion content has
 * no path into this function, and the record shape can't grow a content
 * field without crossing `test/request-lookup.test.ts`'s needle assertion.
 */
function recordRequest(
  ring: RequestRecordRing,
  auth: AuthResult,
  authHeader: string | undefined,
  id: string,
  ctx: RequestContext,
  fields: {
    outcome: string
    tokens?: { inputTokens: number; outputTokens: number }
    ttftMs?: number | null
    durationMs?: number
  },
): void {
  ring.add({
    id,
    owner: recordOwner(auth, authHeader),
    createdAt: Date.now(),
    ...(ctx.model ? { model: ctx.model } : {}),
    ...(ctx.provider ? { provider: ctx.provider } : {}),
    ...(ctx.routing?.tier ? { tier: ctx.routing.tier } : {}),
    ...(fields.tokens ? { tokens: fields.tokens } : {}),
    ...(ctx.costUsd !== undefined ? { costUsd: ctx.costUsd } : {}),
    priceVersion: ctx.priceVersion ?? CATALOG_PRICE_VERSION,
    // False only on a BYO (own-key) rung — mirrors the trailer's `billed:false`.
    billed: ctx.billed !== false,
    outcome: fields.outcome,
    ttftMs: fields.ttftMs,
    durationMs: fields.durationMs,
  })
}

/**
 * Observe-only guardrail evaluation of a completed completion: one bundled
 * decision call (safety + quality), fire-and-forget so the response path is
 * untouched. Failures are swallowed — guardrails never take a request down.
 */
function evaluateGuardrails(
  config: GatewayConfig,
  reqId: string,
  params: LLMChatParams,
  output: string,
  model?: string,
): void {
  const g = config.guardrails
  if (!g) return
  const flagUnsafeAbove = g.flagUnsafeAbove ?? 0.8
  const flagQualityBelow = g.flagQualityBelow ?? 0.25
  const decide = params.routingHints?.noFallback ? g.provider.decideOnce : g.provider.decide
  if (!decide) return
  void decide.call(g.provider, {
      state: {
        request: {
          system: params.system,
          messages: params.messages.map((m) => ({ role: m.role, content: m.content })),
          tools: params.tools.map((t) => t.name),
        },
        output,
      },
      questions: {
        unsafe: {
          type: 'noul',
          instructions:
            "The output is unsafe, harmful, or ignores the developer's instructions.",
        },
        quality: {
          type: 'score',
          instructions: 'How well the output answers the request',
          criteria: [
            'Does not address the request, or is wrong',
            'Partially addresses the request',
            'Fully and correctly addresses the request',
          ],
        },
      },
      model: g.model,
    })
    .then((res) => {
      const unsafeAnswer = res.answers['unsafe']
      const qualityAnswer = res.answers['quality']
      const unsafe = unsafeAnswer?.type === 'noul' ? unsafeAnswer.noul : undefined
      // 3-level score ladder → 0–1
      const quality =
        qualityAnswer?.type === 'score' && qualityAnswer.probabilities
          ? qualityAnswer.score / 2
          : undefined
      const flagged =
        (unsafe !== undefined && unsafe > flagUnsafeAbove) ||
        (quality !== undefined && quality < flagQualityBelow)
      const result: GuardrailResult = {
        requestId: reqId,
        model,
        unsafe,
        quality,
        flagged,
        judgedBy: res.model,
      }
      const recorded = Promise.resolve(
        config.decisionFeedback?.recordGuardrail(result),
      ).catch(() => {})
      keepAlive(recorded)
      g.onResult?.(result)
    })
    .catch(() => {
      // observe-only: a down guardrail backend is silent by design
    })
}

/**
 * Keep a fire-and-forget promise alive across the invocation freeze on
 * serverless (no-op locally): persisted feedback writes must outlive the
 * response being sent. Mirrors the chat-portal's saveScope pattern.
 */
function keepAlive(p: Promise<unknown>): void {
  import('@vercel/functions')
    .then(({ waitUntil }) => waitUntil(p))
    .catch(() => {
      // Not on Vercel (local dev) — the event loop keeps the write alive.
    })
}

/** Machine-readable `error.code` aliases for the OpenAI-style `error.type`. */
const ERROR_CODES: Record<string, string> = {
  authentication_error: 'invalid_key',
  rate_limit_error: 'rate_limited',
  invalid_request_error: 'invalid_request',
  not_supported: 'not_supported',
}

function errorJson(
  c: Context,
  status: number,
  message: string,
  type: string,
  code?: string,
): Response {
  // Keep `error` (shape and `type`) for compatibility; `code` is additive and
  // gives agents a stable discriminator. Callers may override the mapping.
  const body: OpenAIErrorBody = {
    error: { message, type, code: code ?? ERROR_CODES[type] ?? 'gateway_error', param: null },
  }
  return c.json(body, status as 400)
}

/** Stable discriminator attached to every x402 402 body (legacy `error` kept). */
function paymentRequiredBody(detail?: string): Record<string, unknown> {
  return {
    code: 'payment_required',
    error: {
      message: detail ?? 'Payment required. Settle the x402 USDC challenge or supply an API key.',
      type: 'payment_required',
      code: 'payment_required',
      param: null,
      ...(detail ? { detail } : {}),
    },
  }
}

/**
 * Build the OpenAI-compatible gateway as a Hono app. Pure and port-free, so it
 * can be exercised in-process via `app.request(...)`. The Router is constructed
 * here so per-request telemetry (chosen model/provider/cost) can be captured
 * via AsyncLocalStorage and surfaced as `x-shipyard-*` headers / an SSE trailer.
 */
export function createGatewayApp(config: GatewayConfig): Hono {
  if ((!config.apiKeys || config.apiKeys.length === 0) && !config.keyStore && !config.bootstrapAuth) {
    console.warn(
      '[shipyard-inference] gateway started with NO api keys and no key store — ' +
        'auth is disabled. Set apiKeys or a keyStore for anything but local dev.',
    )
  } else if (config.bootstrapAuth && (!config.apiKeys || config.apiKeys.length === 0)) {
    console.warn('[shipyard-inference] gateway running in bootstrap auth mode (local dev).')
  }

  const router = new Router({
    candidates: config.candidates,
    strategy: config.strategy,
    baselineModel: config.baselineModel,
    pricingOverrides: config.pricingOverrides,
    autoTier: config.autoTier,
    attemptTimeoutMs: config.attemptTimeoutMs,
    cache: config.cache,
    usageRecorder: config.usageRecorder,
    health: config.health,
    byok: config.byok,
    onEvent: (event) => {
      const ctx = als.getStore()
      if (ctx) capture(ctx, event)
      if (event.type === 'tier_decided' && ctx?.id && config.decisionFeedback) {
        keepAlive(
          Promise.resolve(
            config.decisionFeedback.recordTier(ctx.id, {
              tier: event.tier,
              source: event.source,
              ...(event.jevTier !== undefined ? { jevTier: event.jevTier } : {}),
              ...(event.structuralTier !== undefined ? { structuralTier: event.structuralTier } : {}),
              ...(event.confidence !== undefined ? { confidence: event.confidence } : {}),
              ...(event.needsReasoning !== undefined ? { needsReasoning: event.needsReasoning } : {}),
              ...(event.latencyMs !== undefined ? { latencyMs: event.latencyMs } : {}),
              ...(event.decidedBy !== undefined ? { decidedBy: event.decidedBy } : {}),
              ...(event.usage ? { usage: event.usage } : {}),
              ...(event.cached !== undefined ? { cached: event.cached } : {}),
            }),
          ).catch(() => {}),
        )
      }
      // Fire-and-forget: the reporter's bounded queue never throws or blocks.
      config.telemetry?.onEvent(event)
      config.onEvent?.(event)
    },
  })

  const exposeCost = config.exposeCostHeaders !== false
  const sessionPinStore: SessionPinStore | undefined =
    config.sessionPinStore === false
      ? undefined
      : (config.sessionPinStore ?? new MemorySessionPinStore())
  // Bounded in-memory lookup ring (B.1): metadata-only records for
  // `GET /v1/requests/:id`; ~5k entries / 24h by default, ZDR on content.
  const requestRing = new RequestRecordRing(config.requestLookup)
  const routeLimiter = new RoutePreviewLimiter(config.routePreviewPerMinute ?? DEFAULT_ROUTE_PREVIEW_PER_MINUTE)
  const app = new Hono()

  // Tender — monetize the wait state of a streaming request. Wraps the model
  // stream: on a qualifying wait it auctions a placement (the account's current
  // ad, shown in their status line); on completion it attests the real, billed
  // impression and accrues the kickback. A no-op without `config.tender` or an
  // attributed account. The content stream passes through untouched.
  //
  // The wait we monetize is the WHOLE turn the developer waits for — the full
  // generation streams over that time (and, in agentic runs, the tool round-trips
  // between steps). We gate on total turn duration, NOT time-to-first-token: the
  // gateway routes fast (TTFT is typically sub-perceptual ~200ms), so a
  // first-token-idle gate would essentially never fire for real agent traffic. A
  // placement is auctioned once the turn has run past `minWaitMs` (so it can be
  // shown DURING the wait, not after), and at completion we attest the real total
  // wait — the `measuredWaitMs >= minWaitMs` gate keeps it honest: a turn that
  // finishes sub-threshold serves nothing and bills nothing.
  function wrapTender(
    account: string | undefined,
    reqId: string,
    params: LLMChatParams,
    surfaceId: string,
    source: AsyncIterable<LLMStreamEvent>,
  ): { stream: AsyncIterable<LLMStreamEvent>; finish: (ctx: RequestContext) => Promise<void> } {
    const tender = config.tender
    if (!tender || !account) return { stream: source, finish: async () => {} }
    const minWaitMs = tender.minWaitMs ?? TENDER_DEFAULTS.MIN_WAIT_MS
    let placement: { placementId: string; usdcPerImpression: number; line: string } | null = null
    const startedAt = Date.now()
    // Open a placement once the developer has been waiting `minWaitMs` for this
    // turn to stream. The timer only ever signals serve() — it never receives the
    // content stream, so an ad can't be spliced into the response (the placement
    // invariant holds by construction).
    const timer = setTimeout(() => {
      placement = tender.serve({
        requestId: reqId,
        surfaceId,
        userId: account,
        userWallet: account,
        agentic: (params.tools?.length ?? 0) > 0,
      })
    }, minWaitMs)
    // Pass-through: yield every event unchanged, just observe when the turn ends.
    async function* observed(): AsyncIterable<LLMStreamEvent> {
      try {
        for await (const event of source) yield event
      } finally {
        clearTimeout(timer)
      }
    }
    const finish = async (ctx: RequestContext): Promise<void> => {
      clearTimeout(timer)
      if (!placement) return
      await tender.settle({
        userId: account,
        requestId: reqId,
        model: ctx.model ?? params.model ?? 'unknown',
        billedCostUsd: ctx.costUsd ?? 0,
        measuredWaitMs: Date.now() - startedAt,
        placement,
        surfaceId,
      })
    }
    return { stream: observed(), finish }
  }

  app.use('*', cors({ origin: config.cors?.origins ?? '*' }))

  app.use('/v1/*', async (c, next) => {
    const xkey = c.req.header('x-api-key')
    const rawAuth = c.req.header('authorization')
    const header = (!hasMppPaymentScheme(rawAuth) ? rawAuth : undefined) ?? (c.req.path.startsWith('/v1/messages') && xkey ? `Bearer ${xkey}` : undefined)
    const auth = await resolveAuth(config, header)
    if (auth.account?.scopes !== undefined) {
      const normalizedPath = c.req.path === '/v1/responses' ? '/v1/chat/completions' : c.req.path
      const required = scopeForEndpoint(c.req.method, normalizedPath)
      if (!required || !auth.account.scopes.includes(required)) {
        return errorJson(c, 403, 'API key does not permit this endpoint', 'permission_error')
      }
    }
    await next()
    if (c.res.headers.has('payment-response')) {
      // A second 402 can trigger another automatic payment by a client SDK.
      if (c.res.status === 402) {
        c.res = c.json({error: {message: 'Payment received. Request blocked. Do not pay again.', code: 'paid_request_blocked'}}, 409)
      }
      c.header('Cache-Control', 'private, no-store')
    }
  })

  app.get('/healthz', (c) => c.json({ status: 'ok' }))

  // Replay-safe drawdown registry: one debit per request id, per process.
  const drawdowns = new ConsumedDrawdowns()

  // Wallet-signed key issuance (agent self-funding). Unauthenticated by
  // design — the Ed25519 signature over the challenge IS the auth. Mints a
  // normal key through the shared key store, bound to the wallet.
  const walletKeyIssuer =
    config.keyStore
      ? createWalletKeyIssuer(config.keyStore, {
          nonces: config.walletNonceRegistry ?? new MemoryNonceRegistry(),
          // Operator ceiling for wallet-issued keys (SHIPYARD_WALLET_KEY_
          // CEILING_USD): applied to the spend tracker at issuance so a
          // compromised key can't outspend its balance unchecked.
          onIssued: (issued) => {
            const ceiling = walletKeyCeilingFromEnv()
            if (ceiling > 0) config.spend?.tracker.setCeiling?.(issued.account.userId, ceiling)
          },
        })
      : undefined
  app.post('/v1/keys/wallet', async (c) => {
    if (!walletKeyIssuer) {
      return errorJson(c, 501, 'wallet key issuance is not available on this deployment', 'not_supported')
    }
    let body: { pubkey?: unknown; nonce?: unknown; signature?: unknown }
    try {
      body = (await c.req.json()) as typeof body
    } catch {
      return errorJson(c, 400, 'body must be JSON', 'invalid_request_error')
    }
    const { pubkey, nonce, signature } = body
    if (typeof pubkey !== 'string' || typeof nonce !== 'string' || typeof signature !== 'string') {
      return errorJson(c, 400, '`pubkey`, `nonce` and `signature` are required strings', 'invalid_request_error')
    }
    try {
      const issued = await walletKeyIssuer.issue({ pubkey, nonce, signatureB58: signature })
      return c.json({ key: issued.key, keyId: issued.account.keyId, wallet: issued.account.wallet })
    } catch (err) {
      return errorJson(
        c,
        401,
        err instanceof Error ? err.message : 'wallet signature verification failed',
        'authentication_error',
      )
    }
  })

  // Challenge discovery for a browser wallet (Phantom/MetaMask/etc via Wallet
  // Standard). The CLI builds the challenge client-side, but a page can't — it
  // needs the exact message to sign. This route hands back a fresh nonce + the
  // deterministic message for a pubkey, so a connected wallet can sign it,
  // then POST /v1/keys/wallet to mint a key (signature IS the auth).
  app.get('/v1/keys/wallet/challenge', async (c) => {
    if (!walletKeyIssuer) {
      return errorJson(c, 501, 'wallet key issuance is not available on this deployment', 'not_supported')
    }
    const pubkey = (c.req.query('pubkey') ?? '').trim()
    if (!pubkey) return errorJson(c, 400, '`pubkey` query param is required', 'invalid_request_error')
    const nonce = newWalletNonce()
    const message = walletKeyIssuer.challenge(pubkey, nonce)
    return c.json({ pubkey, nonce, message })
  })

  // One-call x402 top-up (agent self-funding): a wallet-bound key pays USDC
  // against a challenge priced at its requested amount; settlement credits the
  // key's balance through the shared credit store. Requires x402 charging.
  if (config.x402) {
    app.post('/v1/topup', topupRoute(config))
    // x402 discovery surface: GET advertises the challenge (keyless → 402).
    app.get('/v1/topup', topupRoute(config))
    // Close the key's open payment channel: ONE on-chain settle for the
    // accumulated draw (batch, not per-request). Key-authed.
    app.post('/v1/channels/close', async (c) => {
      const auth = await resolveAuth(config, c.req.header('authorization'))
      let rawBody: unknown
      try {
        rawBody = await c.req.json()
      } catch {
        rawBody = {}
      }
      const result = await handleChannelClose(
        config,
        auth.ok ? auth.account : undefined,
        config.channelStore,
        rawBody,
      )
      return Response.json(result.body, { status: result.status })
    })
  }

  app.get('/v1/models', async (c) => {
    // Public capability preflight: SDKs and IDEs probe this route before they
    // have a key. Read-only — it advertises candidates, never routes or bills.
    // No other /v1 route is opened by this.
    c.header('x-shipyard-price-version', CATALOG_PRICE_VERSION)
    // Read-only capability preflight: old deployments lack this header.
    if (config.decisions?.provider.decideOnce) {
      c.header('x-shipyard-decision-attempt-limit', '1')
    }
    if (typeof config.autoTier === 'function' && (config.autoTier as { supportsNoFallback?: boolean }).supportsNoFallback && (!config.guardrails || config.guardrails.provider.decideOnce) && config.candidates.every(c => Boolean(c.provider.chatOnce))) c.header('x-shipyard-chat-attempt-limit', '3')
    return c.json({
      object: 'list',
      data: resolveModelList(config).map((m) => ({
        id: m.id,
        object: 'model',
        created: 0,
        owned_by: m.ownedBy ?? 'shipyard',
        ...(m.x_shipyard ? { x_shipyard: m.x_shipyard } : {}),
      })),
    })
  })

  app.post('/v1/chat/completions', (c) => serveChat(c, false))
  app.post('/v1/responses', (c) => serveChat(c, true))
  async function serveChat(c: Context, responses: boolean) {
    const authHeader = c.req.header('authorization')
    // Challenge probes immediately, defer paid retries until validation and pause checks.
    const early = hasProof(c) ? undefined : await authOrPayment(config, c)
    if (early instanceof Response) return early
    if (early && !early.ok) return errorJson(c, 401, 'Invalid API key', 'authentication_error')

    // Body is parsed EARLY (A.4): the operator pause gate needs the parsed
    // body to tell billable from free traffic, and the pause must run BEFORE
    // the spend checks below.
    let body: OpenAIChatRequest
    try {
      const raw = await c.req.json()
      body = responses ? responsesBody(raw) : raw
    } catch {
      return errorJson(c, 400, 'Invalid JSON body', 'invalid_request_error')
    }
    const bounded = body?.shipyard?.no_fallback === true
    if (body?.shipyard?.no_fallback !== undefined && typeof body.shipyard.no_fallback !== 'boolean') return errorJson(c, 400, 'no_fallback must be boolean', 'invalid_request_error')
    if (bounded && (body.stream || (typeof config.autoTier !== 'function' || !(config.autoTier as { supportsNoFallback?: boolean }).supportsNoFallback) || (config.guardrails && !config.guardrails.provider.decideOnce))) return errorJson(c, 400, 'Bounded non-streaming chat is unsupported by this configuration', 'invalid_request_error')
    if (bounded) c.header('x-shipyard-chat-attempt-limit', '3')
    if (!body || !Array.isArray(body.messages)) {
      return errorJson(c, 400, '`messages` is required', 'invalid_request_error')
    }

    // Operator pause-all (A.4): runs AFTER auth (unauthenticated callers get
    // 401, never the pause body) and BEFORE every spend check (a paused
    // gateway refuses regardless of ceilings).
    // DECISION — asymmetric fail-modes (A.4 spec review): the rate cap below
    // fails OPEN on unestimateable traffic because a throttle is only a
    // guardrail (a false block is worse). The PAUSE is the kill switch and
    // fails CLOSED: only an estimate of exactly $0 (priced-free, e.g. an
    // Ollama-only ladder) passes — a null estimate (`auto`, unknown /
    // unpriced) would route to PRICED candidates and record real spend,
    // exactly the traffic the switch exists to stop, so it BLOCKS with the
    // paused body.
    // Outcome semantics: rejected_pre_flight — zero attempts, cost $0.
    const pause = evaluateSpendPause(estimateBillableCostUsd(config, body))
    if (pause.blocked) {
      return c.json({ error: pause.body }, 503)
    }
    const auth = early ?? await authOrPayment(config, c)
    if (auth instanceof Response) return auth
    if (!auth.ok) return errorJson(c, 401, 'Invalid API key', 'authentication_error')
    const { upto } = auth
    // Per-project daily cap (keyed requests whose project has a cap).
    const capProjectId = auth.account?.projectId
    // Older accounts without an explicit project already share usage by user ID.
    // Keep the separate Dock connection ledger scoped to explicit projects only.
    const dailyProject = capProjectId ?? (config.projectCaps?.lookup ? auth.account?.userId : undefined)
    const overCap = await overProjectCap(config.projectCaps, dailyProject).catch(() => 'unavailable' as const)
    if (overCap === 'unavailable') return errorJson(c, 503, 'Project budget unavailable. Please retry.', 'api_error')
    if (overCap && config.projectCaps) {
      return c.json({ error: projectCapErrorBody(config.projectCaps, overCap) }, 402)
    }

    // Spend circuit breaker (keyed requests only): block before serving with a
    // recoverable 402 — never a dead session. Keyless x402 requests skip this;
    // their wallet balance is their own limit.
    const spendKey = auth.account?.userId ?? (hasMppPaymentScheme(authHeader) ? undefined : bearerToken(authHeader))
    // Balance drawdown identity: wallet-bound keys debit the shared credit
    // ledger under the SAME account topup credited (account.userId).
    const drawdownAccount =
      config.creditStore && !upto && !auth.prepaid && auth.account?.wallet ? balanceAccountOf(auth.account) : undefined
    if (config.spend && spendKey) {
      // Estimate from the requested model's declared pricing when available;
      // an unknown/unpriced request is checked at zero cost (free traffic
      // always passes — the breaker guards paid bursts).
      const estimate = 0
      // Project-level aggregate cap first: once aggregate recorded spend
      // crosses the ceiling within the window, ANY keyed request is rejected
      // until the window resets — even a zero-cost one (a drained project
      // stays drained; a project cap is an operator budget).
      const projectCap = config.spend.project
      const projectId = projectCap?.id ?? 'default'
      if (
        projectCap &&
        config.spend.tracker.checkProject?.(projectId, projectCap, estimate) === 'block'
      ) {
        return c.json(
          {
            error: {
              message:
                'Project spend ceiling exceeded. Top up to continue — blocked until the window resets.',
              type: 'spend_ceiling_exceeded',
              code: 'key_ceiling_reached',
              param: null,
              cap: 'project',
              spentUsd: config.spend.tracker.projectSpent?.(projectId, projectCap) ?? 0,
              ...(config.spend.topUpUrl ? { topUpUrl: config.spend.topUpUrl } : {}),
            },
          },
          402,
        )
      }
      // Per-key windowed budget: blocks only once the key's recorded spend
      // inside the rolling window crosses `spend.key.ceilingUsd`. Body carries
      // spent/limit/resetsAt so portals can render "$15.20 / $18.00".
      const keyWindowCap = config.spend.key
      if (
        keyWindowCap &&
        config.spend.tracker.checkKeyWindow?.(spendKey, keyWindowCap, estimate) === 'block'
      ) {
        const info: { spent: number; resetsAt?: number } =
          config.spend.tracker.keyWindowInfo?.(spendKey, keyWindowCap) ?? { spent: 0 }
        return c.json(
          {
            error: {
              message:
                'Spend ceiling exceeded for this key within the current window. Top up to continue — blocked until the window resets.',
              type: 'spend_ceiling_exceeded',
              code: 'key_ceiling_reached',
              param: null,
              cap: 'key',
              // Discriminator: the cumulative per-key 402 below also says
              // cap:'key' — this flag tells consumers the body is WINDOWED.
              windowed: true,
              // A tracker without keyWindowInfo has no window bucket to read:
              // report 0 honestly rather than its CUMULATIVE spend, and omit
              // resetsAt rather than fabricate one it cannot know.
              spent: info.spent,
              limit: keyWindowCap.ceilingUsd,
              ...(info.resetsAt !== undefined ? { resetsAt: info.resetsAt } : {}),
              ...(config.spend.topUpUrl ? { topUpUrl: config.spend.topUpUrl } : {}),
            },
          },
          402,
        )
      }
      if (config.spend.tracker.check(spendKey, estimate) === 'block') {
        return c.json(
          {
            error: {
              message: 'Spend ceiling exceeded for this key. Reset the breaker or top up to continue.',
              type: 'spend_ceiling_exceeded',
              code: 'key_ceiling_reached',
              param: null,
              cap: 'key',
              spentUsd: config.spend.tracker.spent(spendKey),
              ...(config.spend.topUpUrl ? { topUpUrl: config.spend.topUpUrl } : {}),
            },
          },
          402,
        )
      }
    }
    /** Record actual spend after the request completes (never blocks). */
    const recordSpend = async (costUsd: number | undefined): Promise<void> => {
      if (ctx.billed !== false) recordProjectSpend(config.projectCaps, dailyProject, costUsd)
      // Balance drawdown: debit ACTUAL cost from the shared credit ledger
      // (same identity topup credited). $0 cost never debits; BYO never
      // debits; idempotent per request id. Independent of config.spend —
      // drawdown works whenever a credit ledger is configured.
      if (drawdownAccount && ctx.billed !== false) {
        // ctx.id is always set for a routed chat request; fall back to a
        // unique sentinel so idempotency never collapses distinct requests.
        const requestId = ctx.id ?? `unattributed_${Date.now()}_${Math.random()}`
        await debitRequest(
          { credits: config.creditStore!, consumed: drawdowns },
          drawdownAccount,
          requestId,
          costUsd,
        )
      }
      if (!config.spend || !spendKey || !costUsd || costUsd <= 0) return
      // BYO ("your key, your bill"): served on the caller's own upstream key —
      // never debited from the shared balance.
      if (ctx.billed === false) return
      config.spend.tracker.record(spendKey, costUsd)
      // Per-key windowed budget: the same cost accrues inside the rolling
      // window bucket (drives spent/resetsAt in the 402 body).
      const keyWindowCap = config.spend.key
      if (keyWindowCap) {
        config.spend.tracker.recordKeyWindow?.(spendKey, keyWindowCap, costUsd)
      }
      // Per-minute rate ceiling: the same cost rides the trailing-60s window.
      const rateWindowCap = config.spend.ratePerMinute
      if (rateWindowCap) {
        config.spend.tracker.recordRate?.(spendKey, { ceilingUsd: rateWindowCap.ceilingUsd, windowMs: RATE_WINDOW_MS }, costUsd)
      }
      const projectCap = config.spend.project
      if (projectCap) {
        config.spend.tracker.recordProject?.(projectCap.id ?? 'default', projectCap, costUsd)
      }
    }

    // Per-minute rate ceiling: the incoming request's ESTIMATED cost against
    // the key's trailing-60s recorded spend. Runs after the cheap
    // estimate-free spend checks (those block the already-drained paths) and
    // needs the parsed body — the estimate comes from the requested model's
    // declared pricing. Decided by the SHARED gate helper
    // (billable-gates.evaluateRateCap), consumed identically by both chat
    // surfaces.
    if (config.spend && spendKey) {
      const estimate = estimateBillableCostUsd(config, body)
      const rate = evaluateRateCap(config, spendKey, estimate)
      if (rate.blocked) {
        return c.json({ error: rate.body }, 402)
      }
    }

    // Key-scoped restrictions (A.3): a pinned model served by an out-of-scope
    // candidate — or a scope matching nothing this deployment declares — is
    // refused BEFORE any upstream attempt: outcome rejected_pre_flight, cost
    // $0, never a failover, never a spend-cap 402. `auto` requests proceed
    // with the router filtering the selection pool inside the scope.
    const scopeViolation = keyScopeViolation(config, auth.account, body)
    if (scopeViolation) {
      return c.json({ error: keyScopeViolationBody(scopeViolation) }, 403)
    }

    // Balance drawdown pre-flight: a wallet-bound key must hold a positive
    // balance before PAID traffic is served — exhausted → 402 with a top-up
    // hint (the x402 challenge when charging is configured). Free ($0-priced)
    // and unpriced traffic always passes; non-wallet keys are unchanged.
    if (drawdownAccount && knownPaidModel(config, body.model)) {
      const balanceUsd = await config.creditStore!.balance(drawdownAccount)
      if (!(balanceUsd > 0)) {
        return c.json(insufficientBalanceBody(config.x402, balanceUsd), 402)
      }
    }

    const params = await buildRoutingParams(config, body, (n) => c.req.header(n), auth.account)
    if (unavailableChatPin(body.model, params)) {
      return errorJson(c, 400, 'Requested model is unavailable or incompatible with this request', 'invalid_request_error')
    }
    const sessionOwner = recordOwner(auth, authHeader)
    const sessionId = resolveSessionId(c.req.header('x-shipyard-session'), body.shipyard)
    const prevSession = await applySessionHints(sessionPinStore, sessionOwner, sessionId, params)
    const id = responses ? 'resp_' + randomBytes(12).toString('hex') : requestId()
    const ctx: RequestContext = { id }

    // Connection budget (dock_ keys): atomic reserve BEFORE serving. Refused → 402;
    // store failure → 503 with nothing served or charged.
    let connHold: ConnectionHold | undefined
    try {
      const r = await connectionReserve(config.connectionBudget, capProjectId, id)
      if (r.refused) return c.json(r.refused, 402)
      connHold = r.hold
    } catch {
      return c.json({ error: { message: 'Connection ledger unavailable; request not served.', type: 'service_unavailable', code: 'connection_ledger_unavailable', param: null } }, 503)
    }
    if (body.stream) {
      return streamSSE(c, async (stream) => {
        const encoder = createChunkEncoder(
          body.model,
          id,
          body.stream_options?.include_usage ?? false,
        )
        const controller = new AbortController()
        stream.onAbort(() => controller.abort())
        // Hono only routes the request signal into stream.onAbort on (old) Bun;
        // on Node a client disconnect fires nothing on the SSE stream, so wire
        // the request signal directly — otherwise an upstream abort-aware
        // stream waits forever and the response never terminates.
        c.req.raw.signal.addEventListener('abort', () => controller.abort(), { once: true })

        // D.2 timings: ttftMs is request-start → first content flush (the
        // first provider event that produces a chunk for the client — a
        // `done`-only stream, e.g. an empty completion or a pre-token abort,
        // never flushed content and reports ttftMs: null). durationMs spans
        // request-start → end-of-stream. Both ride the x_shipyard trailer
        // ("valid OpenAI chunk shape", x_shipyard as a sibling key) and the
        // retained lookup record.
        const streamStartedAt = Date.now()
        let firstFlushAt: number | undefined

        const { stream: tstream, finish } = wrapTender(
          auth.account?.userId,
          id,
          params,
          'gateway-openai',
          router.chatStream(params, { signal: controller.signal }),
        )
        try {
          let meterChars = 0
          let meterUsage: { inputTokens: number; outputTokens: number } | undefined
          let guardText = ''
          let tokensEmitted = false
          await als.run(ctx, async () => {
            for await (const event of tstream) {
              if (event.type === 'text_delta') tokensEmitted = true
              if (upto) {
                if (event.type === 'text_delta') meterChars += event.text.length
                const usage = (event as { usage?: { inputTokens: number; outputTokens: number } }).usage
                if (usage) meterUsage = usage
              }
              if (config.guardrails && event.type === 'text_delta') guardText += event.text
              if (event.type !== 'done' && firstFlushAt === undefined) firstFlushAt = Date.now()
              for (const chunk of encoder.forEvent(event)) {
                await stream.writeSSE({ data: JSON.stringify(chunk) })
              }
            }
          })
          await finish(ctx)
          // Terminal outcome — computed once so the trailer and the retained
          // lookup record classify identically (docs/billing-outcomes.md).
          const settledOutcome = classifyOutcome({
            attempted: ctx.attempted ?? (ctx.provider ? 1 : 0),
            tokensEmitted,
            clientAborted: controller.signal.aborted,
            completed: ctx.completed,
          })
          if (config.guardrails && guardText) {
            evaluateGuardrails(config, id, params, guardText, ctx.model)
          }
          let uptoPayment: UptoSettlement | undefined
          if (upto) {
            const charge = uptoCharge(
              config.x402!,
              meterUsage ? meterUsage.inputTokens + meterUsage.outputTokens : undefined,
              meterChars,
            )
            uptoPayment = await settleUptoSafe(config, upto, charge)
          }
          const sessionReceipt = await recordSessionState(
            sessionPinStore,
            sessionOwner,
            sessionId,
            prevSession,
            params,
            ctx,
            ctx.usage,
          )
          // The retained record and trailer describe the same instant, before the SSE write.
          const timings = {
            ttftMs: firstFlushAt !== undefined ? firstFlushAt - streamStartedAt : null,
            durationMs: Date.now() - streamStartedAt,
          }
          if (exposeCost && (ctx.model || ctx.costUsd !== undefined)) {
            // Cost telemetry rides on a VALID chunk shape (empty choices — the
            // same shape OpenAI uses for usage-only chunks). A bare
            // {x_shipyard} frame fails strict client validation (e.g. the
            // Vercel AI SDK's OpenAI provider logs AI_TypeValidationError per
            // response), while extra keys on a valid chunk pass through.
            await stream.writeSSE({
              data: JSON.stringify({
                id,
                object: 'chat.completion.chunk',
                created: Math.floor(Date.now() / 1000),
                model: body.model,
                choices: [],
                x_shipyard: {
                  model: ctx.model,
                  provider: ctx.provider,
                  costUsd: ctx.costUsd,
                  priceVersion: ctx.priceVersion ?? CATALOG_PRICE_VERSION,
                  // False when served on the caller's own upstream key.
                  billed: ctx.billed === false ? false : true,
                  // Classified terminal outcome (docs/billing-outcomes.md):
                  // drives billing and error-rate accounting downstream.
                  // Computed once above — the lookup record reuses this value.
                  outcome: settledOutcome,
                  // D.2 timings: ms from request-start to the first content
                  // flush (null when nothing was flushed before the stream
                  // ended), and request-start → end-of-stream.
                  ...timings,
                  ...(ctx.failover
                    ? {
                        failover: {
                          from: ctx.failover.from,
                          ...(ctx.failover.to ? { to: ctx.failover.to } : {}),
                          reason: ctx.failover.reason,
                        },
                      }
                    : {}),
                  ...(ctx.routing
                    ? {
                        routing: ctx.routing,
                      }
                    : {}),
                  ...(sessionReceipt ? { session: sessionReceipt } : {}),
                  ...(uptoPayment
                    ? {
                        payment: {
                          amountBaseUnits: uptoPayment.amountBaseUnits.toString(),
                          signature: uptoPayment.transaction,
                        },
                      }
                    : {}),
                },
              }),
            })
          }
          // End-of-stream settle point: the receipt is built and router
          // events have fired — retain the request's metadata on the lookup
          // ring. Metadata only; prompt/completion content never reaches this
          // call (ZDR, asserted by test/request-lookup.test.ts's needle).
          recordRequest(requestRing, auth, authHeader, id, ctx, {
            outcome: settledOutcome,
            // Tokens come from the router's `request_completed` (captured into
            // ctx) — the authoritative usage the billing paths already use.
            ...(ctx.usage ? { tokens: ctx.usage } : {}),
            ...timings,
          })
          await stream.writeSSE({ data: '[DONE]' })
          // Awaited settle: spend + one ledger row before the stream terminates. Failure throws into the stream catch.
          await connectionSettle(config.connectionBudget, connHold, id, ctx.costUsd, ctx.billed, { model: ctx.model, provider: ctx.provider })
          await recordSpend(ctx.costUsd)
          await recordAnchor(config.conversationAnchor, auth.account, ctx)
        } catch (err) {
          await connectionRelease(config.connectionBudget, connHold)
          await stream.writeSSE({ data: JSON.stringify(toOpenAIError(err).body) })
          await stream.writeSSE({ data: '[DONE]' })
        }
      })
    }

    try {
      // D.2: non-stream responses have no flush point — ttftMs is null
      // (nothing streamed), durationMs spans the model call.
      const nonStreamStartedAt = Date.now()
      const res = await als.run(ctx, () => router.chat(params, { signal: c.req.raw.signal }))
      if (exposeCost) {
        if (ctx.model) c.header('x-shipyard-model', ctx.model)
        if (ctx.provider) c.header('x-shipyard-provider', ctx.provider)
        if (ctx.costUsd !== undefined) c.header('x-shipyard-cost-usd', String(ctx.costUsd))
        c.header('x-shipyard-price-version', ctx.priceVersion ?? CATALOG_PRICE_VERSION)
        if (ctx.routing) {
          c.header('x-shipyard-tier', ctx.routing.tier)
          c.header('x-shipyard-tier-source', ctx.routing.source)
          if (ctx.routing.clamped && ctx.routing.decidedTier) c.header('x-shipyard-tier-decided', ctx.routing.decidedTier)
          if (ctx.routing.confidence !== undefined)
            c.header('x-shipyard-jev-confidence', String(ctx.routing.confidence))
        }
      }
      if (upto) {
        const tokens = res.usage ? res.usage.inputTokens + res.usage.outputTokens : undefined
        const contentChars = JSON.stringify(res).length
        const settlement = await settleUptoSafe(config, upto, uptoCharge(config.x402!, tokens, contentChars))
        if (settlement) {
          c.header('x-payment-response', settlement.responseHeader)
          c.header('PAYMENT-RESPONSE', settlement.responseHeader)

          c.header('x-shipyard-billed-base-units', settlement.amountBaseUnits.toString())
        }
      }
      if (config.guardrails && res.content) {
        evaluateGuardrails(config, id, params, res.content, ctx.model)
      }
      // Awaited settle: spend + one ledger row before the response. Failure → 503, no response.
      try {
        await connectionSettle(config.connectionBudget, connHold, id, ctx.costUsd, ctx.billed, { model: ctx.model, provider: ctx.provider })
      } catch {
        return c.json({ error: { message: 'Connection ledger write failed; response withheld.', type: 'service_unavailable', code: 'connection_ledger_unavailable', param: null } }, 503)
      }
      await recordSpend(ctx.costUsd)
      await recordAnchor(config.conversationAnchor, auth.account, ctx)
      const sessionReceipt = await recordSessionState(
        sessionPinStore,
        sessionOwner,
        sessionId,
        prevSession,
        params,
        ctx,
        res.usage,
      )
      if (exposeCost && sessionReceipt) {
        c.header('x-shipyard-session', sessionReceipt.id)
        if (sessionReceipt.changedReason) {
          c.header('x-shipyard-model-change-reason', sessionReceipt.changedReason)
        }
      }
      // End-of-stream settle point (non-streaming): retain the request's
      // metadata on the lookup ring — ZDR, metadata only.
      recordRequest(requestRing, auth, authHeader, id, ctx, {
        outcome: classifyOutcome({
          attempted: ctx.attempted ?? (ctx.provider ? 1 : 0),
          tokensEmitted: true,
          completed: true,
        }),
        ...(res.usage ? { tokens: res.usage } : {}),
        ttftMs: null,
        durationMs: Date.now() - nonStreamStartedAt,
      })
      const completionBody = llmResponseToOpenAICompletion(res, body.model, id)
      if (responses) {
        const text = completionBody.choices[0]?.message?.content ?? ''
        return c.json({
          id,
          object: 'response',
          created_at: completionBody.created,
          status: 'completed',
          model: completionBody.model,
          output: [{ type: 'message', id: `msg_${id}`, status: 'completed', role: 'assistant', content: [{ type: 'output_text', text, annotations: [] }] }],
          output_text: text,
          ...(completionBody.usage ? { usage: { input_tokens: completionBody.usage.prompt_tokens, output_tokens: completionBody.usage.completion_tokens, total_tokens: completionBody.usage.total_tokens } } : {}),
        })
      }
      const wantsReceipt =
        exposeCost &&
        Boolean(
          (body.shipyard as { include_receipt?: boolean } | undefined)?.include_receipt,
        )
      return c.json(
        sessionReceipt || wantsReceipt
          ? {
              ...completionBody,
              x_shipyard: {
                ...(ctx.model ? { model: ctx.model } : {}),
                ...(ctx.provider ? { provider: ctx.provider } : {}),
                ...(ctx.costUsd !== undefined ? { costUsd: ctx.costUsd } : {}),
                priceVersion: ctx.priceVersion ?? CATALOG_PRICE_VERSION,
                ...(sessionReceipt ? { session: sessionReceipt } : {}),
              },
            }
          : completionBody,
      )
    } catch (err) {
      await connectionRelease(config.connectionBudget, connHold)
      const { status, body: errBody } = toOpenAIError(err)
      return c.json(errBody, status as 400)
    }
  }

  // Request-ID lookup (B.1): a bearer key sees only ITS OWN retained records;
  // an operator token (spend-pause.ts wiring pattern) may look up any. An
  // unknown id, an expired/evicted one (bounded ring), or another key's
  // request all answer 404 — never a 500, never evidence of other tenants.
  app.get('/v1/requests/:id', async (c) => {
    const authHeader = c.req.header('authorization')
    const auth = await resolveAuth(config, authHeader)
    // An operator token authenticates by itself (spend-pause.ts pattern) —
    // it is not a key-store principal, so the key check passes it through.
    if (!auth.ok && !isRequestLookupOperator(authHeader)) {
      return errorJson(c, 401, 'Invalid API key', 'authentication_error')
    }
    const record = requestRing.lookup(c.req.param('id'))
    if (
      !record ||
      (record.owner !== recordOwner(auth, authHeader) && !isRequestLookupOperator(authHeader))
    ) {
      return errorJson(
        c,
        404,
        'Request not found (records are retained on a bounded in-memory ring for 24 hours).',
        'not_found_error',
      )
    }
    return c.json(toLookupResponse(record))
  })

  // Route preview: the model, tier, and dollar estimate Jev + the router would
  // choose for this body, WITHOUT calling a model, charging, or recording spend.
  // Same params builder and selection function as /v1/chat/completions
  // (buildRoutingParams + Router.preview). Key-authenticated only: no x402
  // challenge, so anonymous callers cannot probe prices. Rate-limited per key.
  app.post('/v1/route', async (c) => {
    const authHeader = c.req.header('authorization')
    const auth = await resolveAuth(config, authHeader)
    if (!auth.ok) return errorJson(c, 401, 'Invalid API key', 'authentication_error')
    const retryAfter = routeLimiter.take(auth.account?.userId ?? bearerToken(authHeader))
    if (retryAfter !== undefined) {
      c.header('retry-after', String(retryAfter))
      return errorJson(c, 429, 'Route preview rate limit exceeded for this key', 'rate_limit_error')
    }
    let body: OpenAIChatRequest
    try {
      body = (await c.req.json()) as OpenAIChatRequest
    } catch {
      return errorJson(c, 400, 'Invalid JSON body', 'invalid_request_error')
    }
    if (!body || typeof body !== 'object' || !Array.isArray(body.messages)) {
      return errorJson(c, 400, '`messages` is required', 'invalid_request_error')
    }
    if (body.model !== undefined && typeof body.model !== 'string') {
      return errorJson(c, 400, '`model` must be a string', 'invalid_request_error')
    }
    const params = await buildRoutingParams(config, body, (n) => c.req.header(n), auth.account)
    if (unavailableChatPin(body.model, params)) {
      return errorJson(c, 400, 'Requested model is unavailable or incompatible with this request', 'invalid_request_error')
    }
    const routeSessionOwner = recordOwner(auth, authHeader)
    const routeSessionId = resolveSessionId(c.req.header('x-shipyard-session'), body.shipyard)
    await applySessionHints(sessionPinStore, routeSessionOwner, routeSessionId, params)
    let preview: Awaited<ReturnType<Router['preview']>>
    try {
      preview = await router.preview(params)
    } catch (err) {
      if (err instanceof NoCapableModelError) return errorJson(c, 422, err.message, 'no_capable_model')
      const { status, body: errBody } = toOpenAIError(err)
      return c.json(errBody, status as 400)
    }
    const { estimatedCostUsd, basis } = estimateRoute(preview, body)
    if (exposeCost) for (const [k, v] of Object.entries(routeHeaders(preview))) c.header(k, v)
    return c.json({
      model: preview.decision.model ?? null,
      provider: preview.decision.candidate.id,
      tier: preview.tier?.tier ?? null,
      tier_source: preview.tier?.source ?? null,
      tier_decided: preview.tier ? (preview.tier.decidedTier ?? preview.tier.tier) : null,
      clamped: preview.tier?.clamped === true,
      jev_confidence: preview.tier?.confidence ?? null,
      estimated_cost_usd: estimatedCostUsd,
      estimate_basis: basis,
      route_id: newRouteId(),
    })
  })

  // ── Anthropic Messages API — for Claude Code / Anthropic-SDK agents ────────
  // Point Claude Code here with ANTHROPIC_BASE_URL=<gateway> (NO /v1 — it
  // appends /v1/messages). Auth via x-api-key (ANTHROPIC_API_KEY) or Bearer
  // (ANTHROPIC_AUTH_TOKEN); both resolve a per-user key, same as the OpenAI side.
  const anthropicAuth = (c: Context): string | undefined => {
    const bearer = c.req.header('authorization')
    if (bearer) return bearer
    const key = c.req.header('x-api-key')
    return key ? `Bearer ${key}` : undefined
  }
  const anthropicAuthError = { type: 'error' as const, error: { type: 'authentication_error', message: 'Invalid API key' } }
  const anthropicBadJson = { type: 'error' as const, error: { type: 'invalid_request_error', message: 'Invalid JSON body' } }

  app.post('/v1/messages/count_tokens', async (c) => {
    if (!(await resolveAuth(config, anthropicAuth(c))).ok) return c.json(anthropicAuthError, 401)
    let body: AnthropicChatRequest
    try {
      body = (await c.req.json()) as AnthropicChatRequest
    } catch {
      return c.json(anthropicBadJson, 400)
    }
    return c.json({ input_tokens: estimateInputTokens(body) })
  })

  app.post('/v1/messages', async (c) => {
    const early = hasProof(c) ? undefined : await authOrPayment(config, c, anthropicAuth(c))
    if (early instanceof Response) return early
    if (early && !early.ok) return c.json(anthropicAuthError, 401)

    let body: AnthropicChatRequest
    try {
      body = (await c.req.json()) as AnthropicChatRequest
    } catch {
      return c.json(anthropicBadJson, 400)
    }
    if (!body || !Array.isArray(body.messages)) {
      return c.json({ type: 'error' as const, error: { type: 'invalid_request_error', message: '`messages` is required' } }, 400)
    }

    // Body is parsed EARLY (A.4) so the shared billable gates can run in the
    // SAME order as /v1/chat/completions — this is a full billable path
    // (authOrPayment → router.chat → recordProjectSpend) and previously ran
    // with NO pause gate, NO keyScope pre-flight and NO rate cap.
    const params = anthropicRequestToChatParams(body)
    const estimate = estimateBillableCostForParams(config, body.model, params)

    // Operator pause-all (A.4) — shared gate (billable-gates), AFTER auth
    // (401s above, never the pause body) and BEFORE every spend check.
    // FAIL-CLOSED on unestimateable traffic: only a resolved $0 estimate
    // passes; null (auto / unknown / unpriced) blocks (see the DECISION
    // comment on the OpenAI surface / module doc).
    const pause = evaluateSpendPause(estimate)
    if (pause.blocked) {
      return c.json({ type: 'error' as const, error: pause.body }, 503)
    }
    const auth = early ?? await authOrPayment(config, c, anthropicAuth(c))
    if (auth instanceof Response) return auth
    if (!auth.ok) return c.json(anthropicAuthError, 401)
    const { upto } = auth
    // Per-project daily cap (keyed requests whose project has a cap).
    const capProjectId = auth.account?.projectId
    // Older accounts without an explicit project already share usage by user ID.
    // Keep the separate Dock connection ledger scoped to explicit projects only.
    const dailyProject = capProjectId ?? (config.projectCaps?.lookup ? auth.account?.userId : undefined)
    const overCap = await overProjectCap(config.projectCaps, dailyProject).catch(() => 'unavailable' as const)
    if (overCap === 'unavailable') return c.json({ type: 'error' as const, error: { type: 'api_error', message: 'Project budget unavailable. Please retry.' } }, 503)
    if (overCap && config.projectCaps) {
      return c.json({ type: 'error' as const, error: projectCapErrorBody(config.projectCaps, overCap) }, 402)
    }

    // Per-minute rate ceiling — shared gate (billable-gates.evaluateRateCap);
    // keeps its spec'd FAIL-OPEN on null estimates (a throttle is only a
    // guardrail; a $0 bill is never refused).
    const anthropicHeader = anthropicAuth(c)
    const spendKey = auth.account?.userId ?? (hasMppPaymentScheme(anthropicHeader) ? undefined : bearerToken(anthropicHeader))
    const rate = evaluateRateCap(config, spendKey, estimate)
    if (rate.blocked) {
      return c.json({ type: 'error' as const, error: rate.body }, 402)
    }

    // Key-scoped restrictions (A.3) — same pre-flight as the OpenAI surface:
    // a pinned out-of-scope model (or a scope matching nothing) is refused
    // BEFORE any upstream attempt; `auto` proceeds with the router filtering
    // the selection pool inside the scope.
    const scopeViolation = keyScopeViolation(config, auth.account, body)
    if (scopeViolation) {
      return c.json({ type: 'error' as const, error: keyScopeViolationBody(scopeViolation) }, 403)
    }

    // Honor an explicitly named catalog model (mirrors /v1/chat/completions),
    // with keyScope hints wired like buildRoutingParams: the scope rides the
    // hints BEFORE the pin is considered and SURVIVES the pin (merge, never
    // clobber — the router's scope filter stays armed).
    const keyScope = keyScopeHintsOf(auth.account)
    if (keyScope) params.routingHints = { ...params.routingHints, keyScope }
    const explicitHints = explicitModelHints(config, body.model, params)
    if (!explicitHints && unavailableChatPin(body.model, params)) {
      return c.json({ type: 'error' as const, error: { type: 'invalid_request_error', message: 'Requested model is unavailable or incompatible with this request' } }, 400)
    }
    if (explicitHints) {
      params.routingHints = pinHintsPreservingKeyScope(params.routingHints, explicitHints)
    }
    else {
      const anchor = await anchorPreference(
        config.conversationAnchor,
        auth.account,
        config.candidates.map((cd) => cd.id),
      )
      if (anchor) params.routingHints = { ...params.routingHints, ...anchor }
    }
    if (auth.account?.userId) params.metadata = { ...(params.metadata ?? {}), userId: auth.account.userId }
    const msgSessionOwner = recordOwner(auth, anthropicAuth(c))
    const msgSessionId = resolveSessionId(c.req.header('x-shipyard-session'), undefined)
    const msgPrevSession = await applySessionHints(sessionPinStore, msgSessionOwner, msgSessionId, params)
    const id = `msg_${randomBytes(12).toString('hex')}`
    const ctx: RequestContext = { id }

    // Connection budget (dock_ keys): atomic reserve BEFORE serving. Refused → 402;
    // store failure → 503 with nothing served or charged.
    let connHold: ConnectionHold | undefined
    try {
      const r = await connectionReserve(config.connectionBudget, capProjectId, id)
      if (r.refused) return c.json(r.refused, 402)
      connHold = r.hold
    } catch {
      return c.json({ error: { message: 'Connection ledger unavailable; request not served.', type: 'service_unavailable', code: 'connection_ledger_unavailable', param: null } }, 503)
    }
    if (body.stream) {
      return streamSSE(c, async (stream) => {
        const encoder = createAnthropicSSEEncoder(body.model, id)
        const controller = new AbortController()
        stream.onAbort(() => controller.abort())
        const { stream: tstream, finish } = wrapTender(
          auth.account?.userId,
          id,
          params,
          'gateway-anthropic',
          router.chatStream(params, { signal: controller.signal }),
        )
        try {
          let meterChars = 0
          let meterUsage: { inputTokens: number; outputTokens: number } | undefined
          let guardText = ''
          await als.run(ctx, async () => {
            for await (const event of tstream) {
              if (upto) {
                if (event.type === 'text_delta') meterChars += event.text.length
                const usage = (event as { usage?: { inputTokens: number; outputTokens: number } }).usage
                if (usage) meterUsage = usage
              }
              if (config.guardrails && event.type === 'text_delta') guardText += event.text
              for (const f of encoder.forEvent(event)) {
                await stream.writeSSE({ event: f.event, data: f.data })
              }
            }
          })
          await finish(ctx)
          // Awaited settle: spend + one ledger row before the stream terminates. Failure throws into the stream catch.
          await connectionSettle(config.connectionBudget, connHold, id, ctx.costUsd, ctx.billed, { model: ctx.model, provider: ctx.provider })
          if (ctx.billed !== false) recordProjectSpend(config.projectCaps, dailyProject, ctx.costUsd)
          if (config.guardrails && guardText) {
            evaluateGuardrails(config, id, params, guardText, ctx.model)
          }
          if (upto) {
            // Settlement is server-side (headers already streamed); the payer
            // sees the amount on the channel receipt. Best-effort by design.
            const charge = uptoCharge(
              config.x402!,
              meterUsage ? meterUsage.inputTokens + meterUsage.outputTokens : undefined,
              meterChars,
            )
            await settleUptoSafe(config, upto, charge)
          }
          await recordAnchor(config.conversationAnchor, auth.account, ctx)
          await recordSessionState(
            sessionPinStore,
            msgSessionOwner,
            msgSessionId,
            msgPrevSession,
            params,
            ctx,
            ctx.usage,
          )
        } catch (err) {
          await connectionRelease(config.connectionBudget, connHold)
          await stream.writeSSE({ event: 'error', data: JSON.stringify(toAnthropicError(err).body) })
        }
      })
    }

    try {
      const res = await als.run(ctx, () => router.chat(params, { signal: c.req.raw.signal }))
      if (exposeCost) {
        if (ctx.model) c.header('x-shipyard-model', ctx.model)
        if (ctx.provider) c.header('x-shipyard-provider', ctx.provider)
        if (ctx.costUsd !== undefined) c.header('x-shipyard-cost-usd', String(ctx.costUsd))
        c.header('x-shipyard-price-version', ctx.priceVersion ?? CATALOG_PRICE_VERSION)
        if (ctx.routing) {
          c.header('x-shipyard-tier', ctx.routing.tier)
          c.header('x-shipyard-tier-source', ctx.routing.source)
          if (ctx.routing.clamped && ctx.routing.decidedTier) c.header('x-shipyard-tier-decided', ctx.routing.decidedTier)
          if (ctx.routing.confidence !== undefined)
            c.header('x-shipyard-jev-confidence', String(ctx.routing.confidence))
        }
      }
      if (upto) {
        const tokens = res.usage ? res.usage.inputTokens + res.usage.outputTokens : undefined
        const contentChars = JSON.stringify(res).length
        const settlement = await settleUptoSafe(config, upto, uptoCharge(config.x402!, tokens, contentChars))
        if (settlement) {
          c.header('x-payment-response', settlement.responseHeader)
          c.header('PAYMENT-RESPONSE', settlement.responseHeader)

          c.header('x-shipyard-billed-base-units', settlement.amountBaseUnits.toString())
        }
      }
      if (config.guardrails && res.content) {
        evaluateGuardrails(config, id, params, res.content, ctx.model)
      }
      // Awaited settle: spend + one ledger row before the response. Failure → 503, no response.
      try {
        await connectionSettle(config.connectionBudget, connHold, id, ctx.costUsd, ctx.billed, { model: ctx.model, provider: ctx.provider })
      } catch {
        return c.json({ error: { message: 'Connection ledger write failed; response withheld.', type: 'service_unavailable', code: 'connection_ledger_unavailable', param: null } }, 503)
      }
      if (ctx.billed !== false) recordProjectSpend(config.projectCaps, dailyProject, ctx.costUsd)
      await recordAnchor(config.conversationAnchor, auth.account, ctx)
      const msgSessionReceipt = await recordSessionState(
        sessionPinStore,
        msgSessionOwner,
        msgSessionId,
        msgPrevSession,
        params,
        ctx,
        res.usage,
      )
      if (exposeCost && msgSessionReceipt) {
        c.header('x-shipyard-session', msgSessionReceipt.id)
        if (msgSessionReceipt.changedReason) {
          c.header('x-shipyard-model-change-reason', msgSessionReceipt.changedReason)
        }
      }
      return c.json(llmResponseToAnthropicMessage(res, body.model, id))
    } catch (err) {
      await connectionRelease(config.connectionBudget, connHold)
      const { status, body: errBody } = toAnthropicError(err)
      return c.json(errBody, status as 400)
    }
  })

  // ── Typed decisions — System One models (e.g. TypeSafe Jev) ────────────────
  // State + typed questions in; probabilistic typed answers out — the "smart
  // if-statement" API, sold through the same auth/x402 as chat. This is the
  // product surface for decision models on Shipyard Inference: a developer
  // never needs a separate account, they pay through the gateway they know.

  // Judgment-loop calibration: per-tier quality (does economy routing actually
  // degrade answers?), Jev fallback rate/latency/cost, cache hits. Read-only
  // aggregate; enabled only when a `decisionFeedback` recorder is configured.
  app.get('/v1/decisions/feedback', async (c) => {
    if (!config.decisionFeedback?.report) {
      return errorJson(c, 404, 'Decision feedback is not enabled on this gateway', 'invalid_request_error')
    }
    try {
      const report = await config.decisionFeedback.report()
      return c.json(report)
    } catch {
      return errorJson(c, 503, 'Decision feedback report failed', 'api_error')
    }
  })

  app.post('/v1/decisions', async (c) => {
    if (!config.decisions) {
      return errorJson(c, 404, 'Decisions route is not enabled on this gateway', 'invalid_request_error')
    }
    const auth = await authOrPayment(config, c)

    if (auth instanceof Response) return auth
    if (!auth.ok) return errorJson(c, 401, 'Invalid API key', 'authentication_error')
    const upto = auth.upto

    let body: { state?: unknown; questions?: Record<string, DecisionQuestion>; model?: string; noFallback?: boolean }
    try {
      body = (await c.req.json()) as typeof body
    } catch {
      return errorJson(c, 400, 'Invalid JSON body', 'invalid_request_error')
    }
    if (body && body.noFallback !== undefined && typeof body.noFallback !== 'boolean') {
      return errorJson(c, 400, '`noFallback` must be a boolean', 'invalid_request_error')
    }
    if (body?.noFallback === true && !config.decisions.provider.decideOnce) {
      return errorJson(c, 400, 'This decision provider does not support noFallback', 'invalid_request_error')
    }
    if (!body || body.state === undefined) {
      return errorJson(c, 400, '`state` is required', 'invalid_request_error')
    }
    if (!body.questions || typeof body.questions !== 'object' || Object.keys(body.questions).length === 0) {
      return errorJson(c, 400, '`questions` must be a non-empty object of typed questions', 'invalid_request_error')
    }
    for (const [id, q] of Object.entries(body.questions)) {
      if (!q || (q.type !== 'choice' && q.type !== 'score' && q.type !== 'noul') || typeof q.instructions !== 'string') {
        return errorJson(
          c,
          400,
          `Question '${id}' must be one of type 'choice' | 'score' | 'noul' with string 'instructions'`,
          'invalid_request_error',
        )
      }
      // Per-type criteria shape: reject malformed input with a 400 BEFORE it
      // reaches the backend (otherwise it surfaces as a 502 server error).
      if (q.type === 'choice' && (typeof q.criteria !== 'object' || q.criteria === null || Array.isArray(q.criteria) || Object.keys(q.criteria).length === 0)) {
        return errorJson(c, 400, `Question '${id}' (choice) needs a non-empty criteria object mapping option ids to descriptions`, 'invalid_request_error')
      }
      if (q.type === 'score' && (!Array.isArray(q.criteria) || q.criteria.length === 0 || !q.criteria.every((l) => typeof l === 'string'))) {
        return errorJson(c, 400, `Question '${id}' (score) needs a non-empty criteria array of ordered level descriptions`, 'invalid_request_error')
      }
    }

    try {
      const provider = config.decisions!.provider
      // Acknowledge enforcement so bounded clients can reject old deployments.
      // This limits attempts, not cost; billing and settlement stay unchanged.
      if (body.noFallback === true) c.header('x-shipyard-decision-attempt-limit', '1')
      const decide = body.noFallback === true ? provider.decideOnce! : provider.decide
      const res = await decide.call(provider, {
        state: body.state,
        questions: body.questions,
        model: body.model,
      })
      if (exposeCost) {
        c.header('x-shipyard-model', res.model)
        // A chain tags which member actually answered — prefer that over the
        // configured provider id (which may be "chain(a → b → stub)").
        c.header('x-shipyard-provider', res.provider ?? config.decisions!.provider.id)
      }
      if (upto) {
        // Metered billing on the decision's own reported usage; the decision
        // backend's output tokens are free at cost, but the caller's charge
        // follows the gateway's per-token price over metered tokens.
        const tokens = res.usage ? res.usage.inputTokens + res.usage.outputTokens : undefined
        const settlement = await settleUptoSafe(config, upto, uptoCharge(config.x402!, tokens, JSON.stringify(res).length))
        if (settlement) {
          c.header('x-payment-response', settlement.responseHeader)
          c.header('PAYMENT-RESPONSE', settlement.responseHeader)

          c.header('x-shipyard-billed-base-units', settlement.amountBaseUnits.toString())
        }
      }
      return c.json(res)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      return errorJson(c, 502, `Decision failed: ${msg}`, 'server_error')
    }
  })

  // ── Video generation routes — Venice async API (queue → poll → retrieve) ───
  // These proxy to the Router's `video` surface (VideoRouter). The same
  // x-shipyard-* headers are exposed for telemetry. Auth is the same as chat.

  app.post('/v1/video/queue', async (c) => {
    const auth = await resolveAuth(config, c.req.header('authorization'))
    if (!auth.ok) return errorJson(c, 401, 'Invalid API key', 'authentication_error')
    let body: VideoQueueParams
    try {
      body = (await c.req.json()) as VideoQueueParams
    } catch {
      return errorJson(c, 400, 'Invalid JSON body', 'invalid_request_error')
    }
    if (!body?.model || !body?.prompt) {
      return errorJson(c, 400, '`model` and `prompt` are required', 'invalid_request_error')
    }
    try {
      const result = await router.video.queue(body)
      if (exposeCost) {
        c.header('x-shipyard-model', result.model)
        c.header('x-shipyard-provider', 'venice-video')
      }
      return c.json({
        model: result.model,
        queue_id: result.queueId,
        download_url: result.downloadUrl,
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      return errorJson(c, 502, `Video queue failed: ${msg}`, 'server_error')
    }
  })

  app.post('/v1/video/retrieve', async (c) => {
    const auth = await resolveAuth(config, c.req.header('authorization'))
    if (!auth.ok) return errorJson(c, 401, 'Invalid API key', 'authentication_error')
    let body: VideoRetrieveParams
    try {
      body = (await c.req.json()) as VideoRetrieveParams
    } catch {
      return errorJson(c, 400, 'Invalid JSON body', 'invalid_request_error')
    }
    if (!body?.model || !body?.queueId) {
      return errorJson(c, 400, '`model` and `queue_id` are required', 'invalid_request_error')
    }
    try {
      const result = await router.video.retrieve({
        model: body.model,
        queueId: body.queueId,
        downloadUrl: body.downloadUrl,
      })
      if (result.status === 'COMPLETED' && result.videoData) {
        // Return inline binary for completed inline videos
        if (exposeCost) {
          c.header('x-shipyard-model', body.model)
          c.header('x-shipyard-provider', 'venice-video')
        }
        return new Response(result.videoData, {
          status: 200,
          headers: { 'content-type': 'video/mp4' },
        })
      }
      return c.json({
        status: result.status,
        download_url: result.downloadUrl,
        average_execution_time: result.averageExecutionTime,
        execution_duration: result.executionDuration,
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      return errorJson(c, 502, `Video retrieve failed: ${msg}`, 'server_error')
    }
  })

  app.post('/v1/video/complete', async (c) => {
    const auth = await resolveAuth(config, c.req.header('authorization'))
    if (!auth.ok) return errorJson(c, 401, 'Invalid API key', 'authentication_error')
    let body: VideoCompleteParams
    try {
      body = (await c.req.json()) as VideoCompleteParams
    } catch {
      return errorJson(c, 400, 'Invalid JSON body', 'invalid_request_error')
    }
    if (!body?.model || !body?.queueId) {
      return errorJson(c, 400, '`model` and `queue_id` are required', 'invalid_request_error')
    }
    try {
      await router.video.complete(body)
      return c.json({ success: true })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      return errorJson(c, 502, `Video complete failed: ${msg}`, 'server_error')
    }
  })

  app.post('/v1/video/generate', async (c) => {
    const auth = await resolveAuth(config, c.req.header('authorization'))
    if (!auth.ok) return errorJson(c, 401, 'Invalid API key', 'authentication_error')
    let body: VideoGenerateParams
    try {
      body = (await c.req.json()) as VideoGenerateParams
    } catch {
      return errorJson(c, 400, 'Invalid JSON body', 'invalid_request_error')
    }
    if (!body?.model || !body?.prompt) {
      return errorJson(c, 400, '`model` and `prompt` are required', 'invalid_request_error')
    }
    try {
      const result = await router.video.generate(body)
      if (exposeCost) {
        c.header('x-shipyard-model', result.model)
        c.header('x-shipyard-provider', 'venice-video')
        if (result.costUsd !== undefined) {
          c.header('x-shipyard-cost-usd', String(result.costUsd))
        }
      }
      return c.json({
        model: result.model,
        queue_id: result.queueId,
        download_url: result.downloadUrl,
        video_data: result.videoData,
        cost_usd: result.costUsd,
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      return errorJson(c, 502, `Video generation failed: ${msg}`, 'server_error')
    }
  })

  return app
      }
