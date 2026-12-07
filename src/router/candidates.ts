import type { LLMProvider } from '../types.js'

/** Quality tiers, ordered economy < standard < frontier. */
export type ModelTier = 'economy' | 'standard' | 'frontier'

/**
 * Per-route Zero-Data-Retention / privacy qualification:
 *  - `qualified`         — explicit ZDR contract or local-only execution (never retained upstream)
 *  - `provider_default`  — gateway is ZDR (`docs/zdr.md`); upstream follows commercial API policy
 *  - `pending`           — upstream ZDR qualification announced / in progress
 *  - `not_qualified`     — upstream explicitly states ZDR is NOT qualified on this checkpoint/route
 */
export type ZdrQualification = 'qualified' | 'provider_default' | 'pending' | 'not_qualified'

export interface ModelMetadata {
  /** Canonical model id as the provider expects it (e.g. `claude-sonnet-4-5`). */
  model: string
  /** USD per 1M input tokens. */
  inputCostPerMTok: number
  /** USD per 1M output tokens. */
  outputCostPerMTok: number
  /**
   * USD per 1M cache-read tokens (prompt served from the provider's cache).
   * Defaults to 0.1× input (Anthropic ephemeral); set explicitly per provider
   * (e.g. OpenAI cached reads are ~0.5× input).
   */
  cacheReadCostPerMTok?: number
  /** USD per 1M cache-write tokens (Anthropic cache creation). Defaults to 1.25× input. */
  cacheWriteCostPerMTok?: number
  /** Maximum context window in tokens. */
  contextWindow: number
  tier: ModelTier
  /** Free-form capability tags, e.g. `['tools', 'vision', 'json']`. */
  capabilities: string[]
  /** USD per generation for media (video/image/audio) models. */
  costPerGeneration?: number
  /** Media type for non-LLM models (video, image, or audio generation). */
  mediaType?: 'video' | 'image' | 'audio'
  /** Authoritative public pricing source URL for this row, when published. */
  sourceUrl?: string
  /** Alias matching generated catalog snake_case. */
  source_url?: string
  /** ISO date (`YYYY-MM-DD`) when `sourceUrl` was verified. */
  checkedAt?: string
  /** Alias matching generated catalog snake_case. */
  checked_at?: string
  /** Alternate ids that resolve to the same underlying model on this route. */
  aliases?: string[]
  /** Vendor direct list input USD/1M when the metered route price differs. */
  vendorListInputPerMTok?: number
  /** Vendor direct list output USD/1M when the metered route price differs. */
  vendorListOutputPerMTok?: number
  /** Immutable price catalog version governing billing for this row. */
  priceVersion?: string
  /** Per-route ZDR / data-handling qualification. */
  zdrStatus?: ZdrQualification
  /** Public privacy / ZDR policy URL for this route. */
  zdrSourceUrl?: string
  /** When true, NEVER eligible for `model: "auto"` — served only when explicitly pinned. */
  pinOnly?: boolean
  /** When true, checkpoint is uncensored / abliterated (must be labeled everywhere). */
  uncensored?: boolean
}

/**
 * A routable backend: any `LLMProvider` (including another `Router` or a
 * proxied provider) plus the set of models it can serve. Per-candidate model
 * metadata is authoritative for pricing — the same model id behind a proxy
 * can have a different effective price than calling it directly.
 */
export interface ProviderCandidate {
  /** Stable label used for ordering and observability, e.g. `anthropic-primary`. */
  id: string
  provider: LLMProvider
  /**
   * Models this candidate serves. If omitted, the candidate is still usable
   * via `routingHints.pin` or as a `failover` target, but `costOptimized`
   * cannot rank it (no pricing/capability data).
   */
  models?: ModelMetadata[]
}

export const TIER_RANK: Record<ModelTier, number> = {
  economy: 0,
  standard: 1,
  frontier: 2,
}
