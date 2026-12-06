/** Thrown when no configured candidate/model satisfies the routing hints. */
export class NoCapableModelError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'NoCapableModelError'
  }
}

/**
 * Thrown when an upstream provider silently substitutes a different model for
 * a pinned request. Pinned requests must serve the exact model requested (or
 * fail openly with 502 `model_substitution_refused`).
 */
export class PinnedModelSubstitutedError extends Error {
  readonly status = 502
  readonly code = 'model_substitution_refused'
  readonly pinnedModel: string
  readonly servedModel: string

  constructor(pinnedModel: string, servedModel: string) {
    super(
      `[shipyard-inference] Upstream substituted '${servedModel}' for pinned model '${pinnedModel}'; silent model substitution is refused.`,
    )
    this.name = 'PinnedModelSubstitutedError'
    this.pinnedModel = pinnedModel
    this.servedModel = servedModel
  }
}

const KNOWN_RETIREMENT_SNAPS: Readonly<Record<string, readonly string[]>> = {
  'claude-sonnet-4-5': ['claude-sonnet-4-6'],
  'claude-haiku-4-5': ['claude-haiku-4-5-20251001'],
  'claude-opus-4-5': ['claude-opus-4-5-20251101'],
}

function stripNamespace(id: string): string {
  const slash = id.lastIndexOf('/')
  return slash >= 0 ? id.slice(slash + 1) : id
}

export function assertPinnedModelNotSubstituted(
  pinnedModel: string | undefined,
  servedModel: string | undefined,
  aliases?: readonly string[],
): void {
  if (!pinnedModel || !servedModel) return
  const servedNorm = servedModel.trim().toLowerCase()
  if (!servedNorm || servedNorm === 'stub' || servedNorm === 'mock') return

  const pinnedNorm = pinnedModel.trim().toLowerCase()
  const allowed = new Set<string>([pinnedNorm, stripNamespace(pinnedNorm)])
  for (const alias of aliases ?? []) {
    const a = alias.trim().toLowerCase()
    if (a) {
      allowed.add(a)
      allowed.add(stripNamespace(a))
    }
  }
  for (const base of [...allowed]) {
    for (const snap of KNOWN_RETIREMENT_SNAPS[base] ?? []) {
      allowed.add(snap)
    }
  }

  const servedBare = stripNamespace(servedNorm)
  if (allowed.has(servedNorm) || allowed.has(servedBare)) return

  // Allow official dated snapshots of the exact pinned checkpoint (e.g. `gpt-4o-mini-2024-07-18`).
  for (const base of allowed) {
    if (servedNorm.startsWith(`${base}-20`) || servedBare.startsWith(`${base}-20`)) {
      return
    }
  }

  throw new PinnedModelSubstitutedError(pinnedModel, servedModel)
}

/**
 * Detect upstream safety / content-filter / policy refusals (HTTP 400/403 with
 * content_policy_violation / safety / moderation / content filter markers) so
 * the gateway surfaces a structured `content_policy_blocked` code without
 * ever failing over or retrying across providers.
 */
export function isContentPolicyBlocked(err: unknown): boolean {
  if (err == null || typeof err !== 'object') return false
  const code = String((err as { code?: unknown }).code ?? '').toLowerCase()
  if (
    code === 'content_policy_violation' ||
    code === 'content_filter' ||
    code === 'content_policy_blocked' ||
    code === 'moderation_blocked'
  ) {
    return true
  }
  const status = (err as { status?: unknown }).status
  if (typeof status === 'number' && (status < 400 || status >= 500 || status === 429)) {
    return false
  }
  const message = String((err as { message?: unknown }).message ?? '').toLowerCase()
  return (
    message.includes('content_policy') ||
    message.includes('content policy') ||
    message.includes('content filter') ||
    message.includes('content management policy') ||
    message.includes('safety system') ||
    message.includes('usage policy') ||
    message.includes('violates our')
  )
}

/**
 * Classify an error thrown by a provider's `chat()` as retryable, i.e. worth
 * failing over to the next candidate. Covers rate limits (429), upstream
 * outages (5xx), and model-deprecation signals. Non-retryable errors (auth,
 * bad request) propagate immediately so they aren't masked by failover.
 */
export function isRetryable(err: unknown): boolean {
  if (err == null || typeof err !== 'object') return false

  if (isContentPolicyBlocked(err)) return false

  const status = (err as { status?: unknown }).status
  const message = (err as { message?: unknown }).message
  const lowerMessage = typeof message === 'string' ? message.toLowerCase() : ''

  // Retired, deprecated, or provider-missing model IDs (e.g. Anthropic HTTP 404
  // `not_found_error: model: claude-sonnet-4-5 was not found. It was retired...`)
  // MUST fail over to the next candidate before the generic 4xx caller-error guard.
  if (lowerMessage) {
    if (lowerMessage.includes('deprecat') || lowerMessage.includes('was retired') || lowerMessage.includes('retired on')) {
      return true
    }
    if (
      status === 404 &&
      (lowerMessage.includes('not_found_error') ||
        (lowerMessage.includes('model') && lowerMessage.includes('not found')))
    ) {
      return true
    }
    if (lowerMessage.includes('overloaded')) {
      return true
    }
  }

  if (typeof status === 'number') {
    if (status === 429) return true
    if (status >= 500 && status <= 599) return true
    // 4xx other than 429 (and 404 retired/missing model above) are caller errors — don't fail over.
    if (status >= 400 && status < 500) return false
  }

  const code = (err as { code?: unknown }).code
  if (code === 'ETIMEDOUT' || code === 'ECONNRESET' || code === 'ECONNREFUSED') {
    return true
  }

  if (lowerMessage) {
    // Network-ish failures with no status attached.
    if (status === undefined && (lowerMessage.includes('timeout') || lowerMessage.includes('fetch failed'))) {
      return true
    }
  }

  return false
}
