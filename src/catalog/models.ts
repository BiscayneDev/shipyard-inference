/**
 * Single sourced model catalog — the ONLY place per-token cloud prices live.
 *
 * Every published and routed cloud model row lives in {@link SOURCED_CLOUD_MODELS},
 * merged over the generated Nous Portal snapshot (`src/catalog/nous.generated.ts`,
 * synced by `npm run sync:nous`). Routing configs (`app.ts`, `hopscotch.ts`,
 * `DEFAULT_PRICING`), `GET /v1/models`, `GET /api/catalog`, `/pricing`, and
 * `public/agent-docs/*.md` all read from or are validated against this module.
 *
 * Ground rules:
 *  - Zero markup: `inputCostPerMTok` / `outputCostPerMTok` / `cacheReadCostPerMTok`
 *    are the exact rates the gateway meters per route.
 *  - Every published row carries a real `source_url` and ISO `checked_at` date.
 *    Rows whose upstream pricing cannot be verified against an authoritative
 *    public source URL are omitted rather than guessed or softened.
 *  - When a routed rate differs from the vendor's direct list price (e.g.
 *    Nous-routed models running ~20% below list), `vendorListInputPerMTok` and
 *    `vendorListOutputPerMTok` record the vendor list price as a reference.
 *  - `hardwareFit` for local Ollama rows is derived from `src/connect/hardware.ts`.
 */
import type { ModelMetadata, ModelTier, ZdrQualification } from '../router/candidates.js'
import { ladderForHardware, type HardwareProfile } from '../connect/hardware.js'
import {
  NOUS_CATALOG_CHECKED_AT,
  NOUS_CATALOG_SOURCE_URL,
  NOUS_GENERATED_PRICING,
} from './nous.generated.js'

export type HardwareFit = 'runs-on-8gb' | 'needs-32gb' | 'needs-64gb' | 'cloud-only'

export type CatalogRoute =
  | 'anthropic'
  | 'openai'
  | 'hopscotch'
  | 'nous'
  | 'openrouter'
  | 'lyber'
  | 'ollama'

export type { ZdrQualification }

export interface CatalogPriceVersionEntry {
  version: string
  effectiveDate: string
  summary: string
}

/**
 * Append-only version log of Shipyard Inference's published price catalog.
 * The Router's current published price version (`CATALOG_PRICE_VERSION`) governs
 * billing and is stamped onto receipts and request records.
 */
export const CATALOG_PRICE_VERSION_HISTORY: readonly CatalogPriceVersionEntry[] = [
  {
    version: '2026-11-28-v1',
    effectiveDate: '2026-11-28',
    summary: 'Initial single sourced catalog across Anthropic, OpenAI, Hopscotch, Nous Portal, OpenRouter, and local Ollama.',
  },
  {
    version: '2026-12-06-v2',
    effectiveDate: '2026-12-06',
    summary: 'Added per-route ZDR qualification metadata, claude-sonnet-4-6 active alias, and pin-only Lyber abliterated checkpoints.',
  },
]

export const CATALOG_PRICE_VERSION = '2026-12-06-v2'

/** Authoritative sourced row for one (model, route) pair. */
export interface SourcedModelRow {
  /** Canonical model id expected on `route`. */
  id: string
  /** Underlying canonical family/model key so alias rows must agree on price. */
  canonicalModel: string
  /** Alternate ids that resolve to the same model across routes. */
  aliases: string[]
  /** Serving upstream route. */
  route: CatalogRoute
  /** Metered USD per 1M input tokens. */
  inputCostPerMTok: number
  /** Metered USD per 1M output tokens. */
  outputCostPerMTok: number
  /** Metered USD per 1M cache-read tokens (null when provider reports none). */
  cacheReadCostPerMTok: number | null
  /** Metered USD per 1M cache-write tokens, when applicable. */
  cacheWriteCostPerMTok?: number
  /** Maximum context window in tokens. */
  contextWindow: number
  /** Routing quality tier. */
  tier: ModelTier
  /** Supports tool / function calling. */
  tools: boolean
  /** Supports reasoning / extended thinking tokens. */
  reasoning: boolean
  /** Additional capability tags (`vision`, `json`, etc.). */
  capabilities: string[]
  /** Authoritative public pricing source URL. */
  source_url: string
  /** ISO date (`YYYY-MM-DD`) when `source_url` was verified. */
  checked_at: string
  /** Optional vendor direct list input USD/1M when metered route differs. */
  vendorListInputPerMTok?: number
  /** Optional vendor direct list output USD/1M when metered route differs. */
  vendorListOutputPerMTok?: number
  /** Optional URL for the vendor list reference when `source_url` is a proxy catalog. */
  vendorListSourceUrl?: string
  /** Catalog price version governing billing for this row (defaults to `CATALOG_PRICE_VERSION`). */
  price_version?: string
  /** Per-route ZDR / data-handling qualification (defaults by route when omitted). */
  zdr_status?: ZdrQualification
  /** Public privacy / ZDR policy URL for this route. */
  zdr_source_url?: string
  /** True when the model is strictly pin-only (`lyber/*` — never enters `auto`). */
  pinOnly?: boolean
  /** True when the checkpoint is uncensored / abliterated. */
  uncensored?: boolean
}

export interface CatalogEntry {
  /** Canonical model id (Ollama tag for local, provider id for cloud). */
  slug: string
  /** Alternate ids that resolve to the same model. */
  aliases: string[]
  /** Serving provider / route, e.g. `ollama`, `anthropic`, `openai`, `hopscotch`, `nous`. */
  provider: string
  /** Metered route identifier. */
  route: CatalogRoute
  /** USD per 1M input tokens (0 for local). */
  inputPerMTok: number
  /** USD per 1M output tokens (0 for local). */
  outputPerMTok: number
  /** USD per 1M cache-read tokens (null when not declared, 0 for local). */
  cacheReadPerMTok: number | null
  /** Optional vendor direct list input USD/1M when metered route differs. */
  vendorListInputPerMTok?: number
  /** Optional vendor direct list output USD/1M when metered route differs. */
  vendorListOutputPerMTok?: number
  /** Context window in tokens. */
  context: number
  /** Routing quality tier. */
  tier: ModelTier
  /** Supports tool / function calling. */
  tools: boolean
  /** Supports reasoning / thinking. */
  reasoning: boolean
  /** Authoritative source URL for the metered price. */
  source_url: string
  /** ISO date (`YYYY-MM-DD`) when `source_url` was verified. */
  checked_at: string
  /** Published price version governing billing for this row. */
  price_version: string
  /** Per-route ZDR / data-handling qualification. */
  zdr_status: ZdrQualification
  /** Public privacy / ZDR policy URL for this route. */
  zdr_source_url: string
  /** True when the model never enters `auto` selection. */
  pinOnly: boolean
  /** True when the checkpoint is uncensored / abliterated. */
  uncensored: boolean
  /** Minimum hardware class, derived from the ladder. */
  hardwareFit: HardwareFit
  /** Whether the local appliance ladder can serve it at all. */
  localAvailable: boolean
}

const CLAUDE_PRICING_URL = 'https://platform.claude.com/docs/en/about-claude/pricing'
const CLAUDE_PRIVACY_URL = 'https://privacy.anthropic.com/en/articles/10023548-how-long-do-you-store-my-organization-s-data'
const GEMINI_PRICING_URL = 'https://ai.google.dev/gemini-api/docs/pricing'
const GEMINI_PRIVACY_URL = 'https://ai.google.dev/gemini-api/docs/logs-policy'
const OPENAI_PRICING_URL = 'https://developers.openai.com/api/docs/pricing.md'
const OPENAI_PRIVACY_URL = 'https://openai.com/enterprise-privacy/'
const OPENAI_GPT41_NANO_URL = 'https://developers.openai.com/api/docs/models/gpt-4.1-nano.md'
const OPENROUTER_MODELS_URL = 'https://openrouter.ai/api/v1/models'
const OPENROUTER_PRIVACY_URL = 'https://openrouter.ai/docs/guides/features/privacy'
const NOUS_PRIVACY_URL = 'https://nousresearch.com/privacy-policy/'
const LYBER_PRICING_URL = 'https://www.lyber.ai/pricing/'
const LYBER_ZDR_URL = 'https://www.lyber.ai/privacy/#zdr'
const LYBER_HY4_ZDR_URL = 'https://www.lyber.ai/privacy/#hy4-zdr'
const LYBER_ERGO_ZDR_URL = 'https://www.lyber.ai/privacy/#ergo-inference'
const LYBER_QWEN4_ZDR_URL = 'https://www.lyber.ai/privacy/#qwen4-inference'
const LOCAL_LADDER_SOURCE_URL =
  'https://github.com/BiscayneDev/shipyard-inference/blob/main/src/connect/hardware.ts'
const LYBER_CATALOG_CHECKED_AT = '2026-12-06'

export function defaultZdrForRoute(
  route: CatalogRoute,
  modelId?: string,
): { status: ZdrQualification; sourceUrl: string } {
  switch (route) {
    case 'ollama':
      return { status: 'qualified', sourceUrl: LOCAL_LADDER_SOURCE_URL }
    case 'anthropic':
      return { status: 'provider_default', sourceUrl: CLAUDE_PRIVACY_URL }
    case 'openai':
      return { status: 'provider_default', sourceUrl: OPENAI_PRIVACY_URL }
    case 'hopscotch':
      if (modelId?.startsWith('anthropic/')) return { status: 'provider_default', sourceUrl: CLAUDE_PRIVACY_URL }
      if (modelId?.startsWith('google-aistudio/')) return { status: 'provider_default', sourceUrl: GEMINI_PRIVACY_URL }
      return { status: 'provider_default', sourceUrl: OPENAI_PRIVACY_URL }
    case 'nous':
      return { status: 'provider_default', sourceUrl: NOUS_PRIVACY_URL }
    case 'openrouter':
      return { status: 'provider_default', sourceUrl: OPENROUTER_PRIVACY_URL }
    case 'lyber':
      return { status: 'qualified', sourceUrl: LYBER_ZDR_URL }
  }
}

/** Date all hand-curated provider pricing pages were verified. */
export const CURATED_CATALOG_CHECKED_AT = '2026-11-28'

export const SOURCED_CLOUD_MODELS: readonly SourcedModelRow[] = [
  // ── Direct Anthropic route (`app.ts` + SDK) ────────────────────────────────
  {
    id: 'claude-haiku-4-5',
    canonicalModel: 'claude-haiku-4-5',
    aliases: ['anthropic/claude-haiku-4-5-20251001'],
    route: 'anthropic',
    inputCostPerMTok: 1,
    outputCostPerMTok: 5,
    cacheReadCostPerMTok: 0.1,
    cacheWriteCostPerMTok: 1.25,
    contextWindow: 200_000,
    tier: 'economy',
    tools: true,
    reasoning: false,
    capabilities: ['tools', 'vision', 'json'],
    source_url: CLAUDE_PRICING_URL,
    checked_at: CURATED_CATALOG_CHECKED_AT,
  },
  {
    id: 'claude-sonnet-4-5',
    canonicalModel: 'claude-sonnet-4-5',
    aliases: [],
    route: 'anthropic',
    inputCostPerMTok: 3,
    outputCostPerMTok: 15,
    cacheReadCostPerMTok: 0.3,
    cacheWriteCostPerMTok: 3.75,
    contextWindow: 200_000,
    tier: 'standard',
    tools: true,
    reasoning: true,
    capabilities: ['tools', 'vision', 'json', 'reasoning'],
    source_url: CLAUDE_PRICING_URL,
    checked_at: CURATED_CATALOG_CHECKED_AT,
  },
  {
    id: 'claude-sonnet-4-6',
    canonicalModel: 'claude-sonnet-4-6',
    aliases: [],
    route: 'anthropic',
    inputCostPerMTok: 3,
    outputCostPerMTok: 15,
    cacheReadCostPerMTok: 0.3,
    cacheWriteCostPerMTok: 3.75,
    contextWindow: 200_000,
    tier: 'standard',
    tools: true,
    reasoning: true,
    capabilities: ['tools', 'vision', 'json', 'reasoning'],
    source_url: CLAUDE_PRICING_URL,
    checked_at: CURATED_CATALOG_CHECKED_AT,
  },
  {
    id: 'claude-opus-4-5',
    canonicalModel: 'claude-opus-4-5',
    aliases: [],
    route: 'anthropic',
    inputCostPerMTok: 5,
    outputCostPerMTok: 25,
    cacheReadCostPerMTok: 0.5,
    cacheWriteCostPerMTok: 6.25,
    contextWindow: 200_000,
    tier: 'frontier',
    tools: true,
    reasoning: true,
    capabilities: ['tools', 'vision', 'json', 'reasoning'],
    source_url: CLAUDE_PRICING_URL,
    checked_at: CURATED_CATALOG_CHECKED_AT,
  },

  // ── Direct OpenAI route (`app.ts` + SDK) ───────────────────────────────────
  {
    id: 'gpt-4o-mini',
    canonicalModel: 'gpt-4o-mini',
    aliases: ['openai-main/gpt-4o-mini'],
    route: 'openai',
    inputCostPerMTok: 0.15,
    outputCostPerMTok: 0.6,
    cacheReadCostPerMTok: 0.075,
    contextWindow: 128_000,
    tier: 'economy',
    tools: true,
    reasoning: false,
    capabilities: ['tools', 'vision', 'json'],
    source_url: OPENAI_PRICING_URL,
    checked_at: CURATED_CATALOG_CHECKED_AT,
  },
  {
    id: 'gpt-4.1-mini',
    canonicalModel: 'gpt-4.1-mini',
    aliases: [],
    route: 'openai',
    inputCostPerMTok: 0.4,
    outputCostPerMTok: 1.6,
    cacheReadCostPerMTok: 0.1,
    contextWindow: 1_047_576,
    tier: 'standard',
    tools: true,
    reasoning: false,
    capabilities: ['tools', 'vision', 'json'],
    source_url: OPENAI_PRICING_URL,
    checked_at: CURATED_CATALOG_CHECKED_AT,
  },
  {
    id: 'gpt-4.1',
    canonicalModel: 'gpt-4.1',
    aliases: [],
    route: 'openai',
    inputCostPerMTok: 2,
    outputCostPerMTok: 8,
    cacheReadCostPerMTok: 0.5,
    contextWindow: 1_047_576,
    tier: 'frontier',
    tools: true,
    reasoning: false,
    capabilities: ['tools', 'vision', 'json'],
    source_url: OPENAI_PRICING_URL,
    checked_at: CURATED_CATALOG_CHECKED_AT,
  },
  {
    id: 'gpt-4o',
    canonicalModel: 'gpt-4o',
    aliases: [],
    route: 'openai',
    inputCostPerMTok: 2.5,
    outputCostPerMTok: 10,
    cacheReadCostPerMTok: 1.25,
    contextWindow: 128_000,
    tier: 'standard',
    tools: true,
    reasoning: false,
    capabilities: ['tools', 'vision', 'json'],
    source_url: OPENAI_PRICING_URL,
    checked_at: CURATED_CATALOG_CHECKED_AT,
  },
  {
    id: 'gpt-4.1-nano',
    canonicalModel: 'gpt-4.1-nano',
    aliases: [],
    route: 'openai',
    inputCostPerMTok: 0.1,
    outputCostPerMTok: 0.4,
    cacheReadCostPerMTok: 0.025,
    contextWindow: 1_047_576,
    tier: 'economy',
    tools: true,
    reasoning: false,
    capabilities: ['tools', 'vision', 'json'],
    source_url: OPENAI_GPT41_NANO_URL,
    checked_at: CURATED_CATALOG_CHECKED_AT,
  },

  // ── Hopscotch multi-provider route (`src/providers/hopscotch.ts`) ──────────
  {
    id: 'anthropic/claude-haiku-4-5-20251001',
    canonicalModel: 'claude-haiku-4-5',
    aliases: ['claude-haiku-4-5'],
    route: 'hopscotch',
    inputCostPerMTok: 1,
    outputCostPerMTok: 5,
    cacheReadCostPerMTok: 0.1,
    cacheWriteCostPerMTok: 1.25,
    contextWindow: 200_000,
    tier: 'economy',
    tools: true,
    reasoning: false,
    capabilities: ['tools', 'json', 'vision'],
    source_url: CLAUDE_PRICING_URL,
    checked_at: CURATED_CATALOG_CHECKED_AT,
  },
  {
    id: 'anthropic/claude-sonnet-5',
    canonicalModel: 'claude-sonnet-5',
    aliases: [],
    route: 'hopscotch',
    inputCostPerMTok: 2,
    outputCostPerMTok: 10,
    cacheReadCostPerMTok: 0.2,
    cacheWriteCostPerMTok: 2.5,
    contextWindow: 1_000_000,
    tier: 'frontier',
    tools: true,
    reasoning: true,
    capabilities: ['tools', 'json', 'vision', 'reasoning'],
    source_url: CLAUDE_PRICING_URL,
    checked_at: CURATED_CATALOG_CHECKED_AT,
  },
  {
    id: 'openai-main/gpt-4o-mini',
    canonicalModel: 'gpt-4o-mini',
    aliases: ['gpt-4o-mini'],
    route: 'hopscotch',
    inputCostPerMTok: 0.15,
    outputCostPerMTok: 0.6,
    cacheReadCostPerMTok: 0.075,
    contextWindow: 128_000,
    tier: 'economy',
    tools: true,
    reasoning: false,
    capabilities: ['tools', 'json', 'vision'],
    source_url: OPENAI_PRICING_URL,
    checked_at: CURATED_CATALOG_CHECKED_AT,
  },
  {
    id: 'openai-main/gpt-5',
    canonicalModel: 'gpt-5',
    aliases: [],
    route: 'hopscotch',
    inputCostPerMTok: 1.25,
    outputCostPerMTok: 10,
    cacheReadCostPerMTok: 0.125,
    contextWindow: 400_000,
    tier: 'frontier',
    tools: true,
    reasoning: true,
    capabilities: ['tools', 'json', 'vision', 'reasoning'],
    source_url: OPENAI_PRICING_URL,
    checked_at: CURATED_CATALOG_CHECKED_AT,
  },
  {
    id: 'google-aistudio/gemini-3.1-flash-lite',
    canonicalModel: 'gemini-3.1-flash-lite',
    aliases: [],
    route: 'hopscotch',
    inputCostPerMTok: 0.25,
    outputCostPerMTok: 1.5,
    cacheReadCostPerMTok: 0.025,
    cacheWriteCostPerMTok: 0.25,
    contextWindow: 1_048_576,
    tier: 'economy',
    tools: false,
    reasoning: false,
    capabilities: ['json', 'vision'],
    source_url: GEMINI_PRICING_URL,
    checked_at: CURATED_CATALOG_CHECKED_AT,
  },
  {
    id: 'google-aistudio/gemini-3.5-flash-lite',
    canonicalModel: 'gemini-3.5-flash-lite',
    aliases: [],
    route: 'hopscotch',
    inputCostPerMTok: 0.3,
    outputCostPerMTok: 2.5,
    cacheReadCostPerMTok: 0.03,
    cacheWriteCostPerMTok: 0.3,
    contextWindow: 1_048_576,
    tier: 'standard',
    tools: false,
    reasoning: false,
    capabilities: ['json', 'vision'],
    source_url: GEMINI_PRICING_URL,
    checked_at: CURATED_CATALOG_CHECKED_AT,
  },

  // ── Nous Portal discounted cloud routes (~20% below vendor list) ───────────
  {
    id: 'openai/gpt-4.1-nano',
    canonicalModel: 'nous:openai/gpt-4.1-nano',
    aliases: [],
    route: 'nous',
    inputCostPerMTok: 0.08,
    outputCostPerMTok: 0.32,
    cacheReadCostPerMTok: 0.024,
    contextWindow: 1_047_576,
    tier: 'economy',
    tools: true,
    reasoning: false,
    capabilities: ['tools', 'vision', 'json'],
    source_url: NOUS_CATALOG_SOURCE_URL,
    checked_at: NOUS_CATALOG_CHECKED_AT,
    vendorListInputPerMTok: 0.1,
    vendorListOutputPerMTok: 0.4,
    vendorListSourceUrl: OPENAI_GPT41_NANO_URL,
  },
  {
    id: 'openai/gpt-4.1-mini',
    canonicalModel: 'nous:openai/gpt-4.1-mini',
    aliases: [],
    route: 'nous',
    inputCostPerMTok: 0.32,
    outputCostPerMTok: 1.28,
    cacheReadCostPerMTok: 0.08,
    contextWindow: 1_047_576,
    tier: 'standard',
    tools: true,
    reasoning: false,
    capabilities: ['tools', 'vision', 'json'],
    source_url: NOUS_CATALOG_SOURCE_URL,
    checked_at: NOUS_CATALOG_CHECKED_AT,
    vendorListInputPerMTok: 0.4,
    vendorListOutputPerMTok: 1.6,
    vendorListSourceUrl: OPENAI_PRICING_URL,
  },
  {
    id: 'openai/gpt-4.1',
    canonicalModel: 'nous:openai/gpt-4.1',
    aliases: [],
    route: 'nous',
    inputCostPerMTok: 1.6,
    outputCostPerMTok: 6.4,
    cacheReadCostPerMTok: 0.4,
    contextWindow: 1_047_576,
    tier: 'frontier',
    tools: true,
    reasoning: false,
    capabilities: ['tools', 'vision', 'json'],
    source_url: NOUS_CATALOG_SOURCE_URL,
    checked_at: NOUS_CATALOG_CHECKED_AT,
    vendorListInputPerMTok: 2,
    vendorListOutputPerMTok: 8,
    vendorListSourceUrl: OPENAI_PRICING_URL,
  },
  {
    id: 'anthropic/claude-haiku-4.5',
    canonicalModel: 'nous:anthropic/claude-haiku-4.5',
    aliases: [],
    route: 'nous',
    inputCostPerMTok: 0.8,
    outputCostPerMTok: 4,
    cacheReadCostPerMTok: 0.08,
    contextWindow: 200_000,
    tier: 'economy',
    tools: true,
    reasoning: false,
    capabilities: ['tools', 'vision', 'json'],
    source_url: NOUS_CATALOG_SOURCE_URL,
    checked_at: NOUS_CATALOG_CHECKED_AT,
    vendorListInputPerMTok: 1,
    vendorListOutputPerMTok: 5,
    vendorListSourceUrl: CLAUDE_PRICING_URL,
  },
  {
    id: 'anthropic/claude-sonnet-4.5',
    canonicalModel: 'nous:anthropic/claude-sonnet-4.5',
    aliases: [],
    route: 'nous',
    inputCostPerMTok: 2.4,
    outputCostPerMTok: 12,
    cacheReadCostPerMTok: 0.24,
    contextWindow: 1_000_000,
    tier: 'standard',
    tools: true,
    reasoning: true,
    capabilities: ['tools', 'vision', 'json', 'reasoning'],
    source_url: NOUS_CATALOG_SOURCE_URL,
    checked_at: NOUS_CATALOG_CHECKED_AT,
    vendorListInputPerMTok: 3,
    vendorListOutputPerMTok: 15,
    vendorListSourceUrl: CLAUDE_PRICING_URL,
  },

  // ── OpenRouter open-weight Hermes 4 ────────────────────────────────────────
  {
    id: 'nousresearch/hermes-4-405b',
    canonicalModel: 'hermes-4-405b',
    aliases: [],
    route: 'openrouter',
    inputCostPerMTok: 1,
    outputCostPerMTok: 3,
    cacheReadCostPerMTok: 0.2,
    contextWindow: 131_072,
    tier: 'standard',
    tools: true,
    reasoning: true,
    capabilities: ['tools', 'json', 'reasoning'],
    source_url: OPENROUTER_MODELS_URL,
    checked_at: CURATED_CATALOG_CHECKED_AT,
  },

  // ── Lyber pin-only uncensored / abliterated checkpoints (`src/providers/lyber.ts`) ──
  // Policy: NEVER eligible for `model: "auto"` (`pinOnly: true`), explicitly labeled
  // `uncensored: true`, metered at published Lyber list rates (zero markup), and
  // carrying Lyber's exact per-checkpoint ZDR qualification (`qualified` / `pending` / `not_qualified`).
  {
    id: 'lyber/deepseek-v4.1-flash-1017-abliterated',
    canonicalModel: 'lyber:deepseek-v4.1-flash-1017-abliterated',
    aliases: [],
    route: 'lyber',
    inputCostPerMTok: 0.29,
    outputCostPerMTok: 0.99,
    cacheReadCostPerMTok: 0.029,
    contextWindow: 1_048_576,
    tier: 'economy',
    tools: true,
    reasoning: true,
    capabilities: ['tools', 'json', 'reasoning', 'uncensored'],
    source_url: LYBER_PRICING_URL,
    checked_at: LYBER_CATALOG_CHECKED_AT,
    price_version: CATALOG_PRICE_VERSION,
    zdr_status: 'qualified',
    zdr_source_url: LYBER_ZDR_URL,
    pinOnly: true,
    uncensored: true,
  },
  {
    id: 'lyber/ling-3.1-flash-abliterated',
    canonicalModel: 'lyber:ling-3.1-flash-abliterated',
    aliases: [],
    route: 'lyber',
    inputCostPerMTok: 0.29,
    outputCostPerMTok: 0.99,
    cacheReadCostPerMTok: 0.029,
    contextWindow: 1_048_576,
    tier: 'economy',
    tools: true,
    reasoning: true,
    capabilities: ['tools', 'json', 'reasoning', 'uncensored'],
    source_url: LYBER_PRICING_URL,
    checked_at: LYBER_CATALOG_CHECKED_AT,
    price_version: CATALOG_PRICE_VERSION,
    zdr_status: 'qualified',
    zdr_source_url: LYBER_ZDR_URL,
    pinOnly: true,
    uncensored: true,
  },
  {
    id: 'lyber/qwen4-35b-a3b-abliterated',
    canonicalModel: 'lyber:qwen4-35b-a3b-abliterated',
    aliases: [],
    route: 'lyber',
    inputCostPerMTok: 0.04,
    outputCostPerMTok: 0.15,
    cacheReadCostPerMTok: 0.005,
    contextWindow: 262_144,
    tier: 'economy',
    tools: true,
    reasoning: true,
    capabilities: ['tools', 'vision', 'json', 'reasoning', 'uncensored'],
    source_url: LYBER_PRICING_URL,
    checked_at: LYBER_CATALOG_CHECKED_AT,
    price_version: CATALOG_PRICE_VERSION,
    zdr_status: 'not_qualified',
    zdr_source_url: LYBER_QWEN4_ZDR_URL,
    pinOnly: true,
    uncensored: true,
  },
  {
    id: 'lyber/ergo-abliterated',
    canonicalModel: 'lyber:ergo-abliterated',
    aliases: [],
    route: 'lyber',
    inputCostPerMTok: 1.1,
    outputCostPerMTok: 3.33,
    cacheReadCostPerMTok: 0.33,
    contextWindow: 1_048_576,
    tier: 'standard',
    tools: true,
    reasoning: true,
    capabilities: ['tools', 'json', 'reasoning', 'uncensored'],
    source_url: LYBER_PRICING_URL,
    checked_at: LYBER_CATALOG_CHECKED_AT,
    price_version: CATALOG_PRICE_VERSION,
    zdr_status: 'pending',
    zdr_source_url: LYBER_ERGO_ZDR_URL,
    pinOnly: true,
    uncensored: true,
  },
  {
    id: 'lyber/hy4-abliterated',
    canonicalModel: 'lyber:hy4-abliterated',
    aliases: [],
    route: 'lyber',
    inputCostPerMTok: 1.35,
    outputCostPerMTok: 3.75,
    cacheReadCostPerMTok: 0.1,
    contextWindow: 1_048_576,
    tier: 'standard',
    tools: true,
    reasoning: true,
    capabilities: ['tools', 'json', 'reasoning', 'uncensored'],
    source_url: LYBER_PRICING_URL,
    checked_at: LYBER_CATALOG_CHECKED_AT,
    price_version: CATALOG_PRICE_VERSION,
    zdr_status: 'qualified',
    zdr_source_url: LYBER_HY4_ZDR_URL,
    pinOnly: true,
    uncensored: true,
  },
  {
    id: 'lyber/kimi-k31-pro-abliterated',
    canonicalModel: 'lyber:kimi-k31-pro-abliterated',
    aliases: [],
    route: 'lyber',
    inputCostPerMTok: 4,
    outputCostPerMTok: 15,
    cacheReadCostPerMTok: 0.4,
    contextWindow: 262_144,
    tier: 'frontier',
    tools: true,
    reasoning: true,
    capabilities: ['tools', 'json', 'reasoning', 'uncensored'],
    source_url: LYBER_PRICING_URL,
    checked_at: LYBER_CATALOG_CHECKED_AT,
    price_version: CATALOG_PRICE_VERSION,
    zdr_status: 'qualified',
    zdr_source_url: LYBER_ZDR_URL,
    pinOnly: true,
    uncensored: true,
  },
]

/** Convert a sourced catalog row to the router's `ModelMetadata` shape. */
export function toModelMetadata(row: SourcedModelRow): ModelMetadata {
  const defZdr = defaultZdrForRoute(row.route, row.id)
  return {
    model: row.id,
    inputCostPerMTok: row.inputCostPerMTok,
    outputCostPerMTok: row.outputCostPerMTok,
    ...(row.cacheReadCostPerMTok !== null ? { cacheReadCostPerMTok: row.cacheReadCostPerMTok } : {}),
    ...(row.cacheWriteCostPerMTok !== undefined
      ? { cacheWriteCostPerMTok: row.cacheWriteCostPerMTok }
      : {}),
    contextWindow: row.contextWindow,
    tier: row.tier,
    capabilities: [...row.capabilities],
    sourceUrl: row.source_url,
    checkedAt: row.checked_at,
    priceVersion: row.price_version ?? CATALOG_PRICE_VERSION,
    zdrStatus: row.zdr_status ?? defZdr.status,
    zdrSourceUrl: row.zdr_source_url ?? defZdr.sourceUrl,
    ...(row.pinOnly ? { pinOnly: true } : {}),
    ...(row.uncensored ? { uncensored: true } : {}),
    ...(row.aliases.length > 0 ? { aliases: [...row.aliases] } : {}),
    ...(row.vendorListInputPerMTok !== undefined
      ? { vendorListInputPerMTok: row.vendorListInputPerMTok }
      : {}),
    ...(row.vendorListOutputPerMTok !== undefined
      ? { vendorListOutputPerMTok: row.vendorListOutputPerMTok }
      : {}),
  }
}

/** Pick specific models on a route from the single sourced catalog. */
export function catalogModelsForRoute(route: CatalogRoute, ids?: readonly string[]): ModelMetadata[] {
  const matching = SOURCED_CLOUD_MODELS.filter((r) => r.route === route)
  if (!ids) return matching.map(toModelMetadata)
  return ids.map((id) => {
    const row = matching.find((r) => r.id === id)
    if (!row) {
      throw new Error(`[shipyard-catalog] Unknown catalog model '${id}' for route '${route}'`)
    }
    return toModelMetadata(row)
  })
}

/** Look up a single sourced row by model id (optionally scoped to a route). */
export function findCatalogRow(modelId: string, route?: CatalogRoute): SourcedModelRow | undefined {
  const norm = modelId.trim().toLowerCase()
  if (route) {
    const exact = SOURCED_CLOUD_MODELS.find((r) => r.route === route && r.id.toLowerCase() === norm)
    if (exact) return exact
  }
  const curated = SOURCED_CLOUD_MODELS.find((r) => r.id.toLowerCase() === norm)
  if (curated) return curated
  const nousEntry = Object.entries(NOUS_GENERATED_PRICING).find(([k]) => k.toLowerCase() === norm)
  if (nousEntry) {
    const [id, row] = nousEntry
    const defZdr = defaultZdrForRoute('nous', id)
    return {
      id,
      canonicalModel: `nous:${id}`,
      aliases: [],
      route: 'nous',
      inputCostPerMTok: row.inputCostPerMTok,
      outputCostPerMTok: row.outputCostPerMTok,
      cacheReadCostPerMTok: row.cacheReadCostPerMTok ?? null,
      contextWindow: row.contextWindow,
      tier: row.tier,
      tools: row.capabilities.includes('tools'),
      reasoning: row.capabilities.includes('reasoning'),
      capabilities: [...row.capabilities],
      source_url: row.source_url,
      checked_at: row.checked_at,
      price_version: CATALOG_PRICE_VERSION,
      zdr_status: defZdr.status,
      zdr_source_url: defZdr.sourceUrl,
    }
  }
  return undefined
}

/** Default model list wired on the direct `anthropic` candidate (`app.ts`). */
export const DIRECT_ANTHROPIC_MODELS: ModelMetadata[] = catalogModelsForRoute('anthropic', [
  'claude-haiku-4-5',
  'claude-sonnet-4-6',
  'claude-sonnet-4-5',
])

/**
 * Default model list wired on the direct `openai` candidate (`app.ts`).
 * `gpt-4.1-nano` is omitted here because OpenAI's model page lists it as Shut
 * down on direct API; `gpt-4o-mini` serves the direct OpenAI economy rung.
 */
export const DIRECT_OPENAI_MODELS: ModelMetadata[] = catalogModelsForRoute('openai', [
  'gpt-4o-mini',
  'gpt-4.1-mini',
  'gpt-4.1',
])

export const PUBLISHED_PRICING_ROWS: readonly SourcedModelRow[] = SOURCED_CLOUD_MODELS.filter(
  (r) =>
    (r.route === 'anthropic' && ['claude-haiku-4-5', 'claude-sonnet-4-5'].includes(r.id)) ||
    (r.route === 'openai' && ['gpt-4o-mini', 'gpt-4.1-mini', 'gpt-4.1'].includes(r.id)) ||
    r.route === 'hopscotch' ||
    (r.route === 'nous' && ['openai/gpt-4.1', 'anthropic/claude-sonnet-4.5'].includes(r.id)),
)

/** Build the `Record<modelId, Omit<ModelMetadata, 'model'>>` backing `DEFAULT_PRICING`. */
export function buildDefaultPricing(): Record<string, Omit<ModelMetadata, 'model'>> {
  const out: Record<string, Omit<ModelMetadata, 'model'>> = { ...NOUS_GENERATED_PRICING }
  for (const row of SOURCED_CLOUD_MODELS) {
    const { model: _m, ...meta } = toModelMetadata(row)
    out[row.id] = meta
  }
  return out
}

/** Synthetic profiles used only to classify fit — never probed. */
const FIT_PROFILES: Array<{ ramGb: number; fit: HardwareFit }> = [
  { ramGb: 8, fit: 'runs-on-8gb' },
  { ramGb: 32, fit: 'needs-32gb' },
  { ramGb: 64, fit: 'needs-64gb' },
]

export function hardwareFitForLadderModel(slug: string): HardwareFit {
  const profile = (ramGb: number): HardwareProfile => ({
    totalRamGb: ramGb,
    chip: 'classification',
    platform: 'darwin',
  })
  for (const { ramGb, fit } of FIT_PROFILES) {
    if (ladderForHardware(profile(ramGb)).models.some((m) => m.model === slug)) return fit
  }
  return 'needs-64gb'
}

function localEntries(): CatalogEntry[] {
  const ladder = ladderForHardware({ totalRamGb: 256, chip: 'catalog', platform: 'darwin' })
  const defZdr = defaultZdrForRoute('ollama')
  return ladder.models.map((m) => ({
    slug: m.model,
    aliases: [],
    provider: 'ollama',
    route: 'ollama',
    inputPerMTok: 0,
    outputPerMTok: 0,
    cacheReadPerMTok: 0,
    context: m.contextWindow,
    tier: m.tier,
    tools: true,
    reasoning: false,
    source_url: LOCAL_LADDER_SOURCE_URL,
    checked_at: CURATED_CATALOG_CHECKED_AT,
    price_version: CATALOG_PRICE_VERSION,
    zdr_status: defZdr.status,
    zdr_source_url: defZdr.sourceUrl,
    pinOnly: false,
    uncensored: false,
    hardwareFit: hardwareFitForLadderModel(m.model),
    localAvailable: true,
  }))
}

function cloudEntries(): CatalogEntry[] {
  const curatedIds = new Set(SOURCED_CLOUD_MODELS.map((r) => r.id))
  const nousZdr = defaultZdrForRoute('nous')
  const nousRows: CatalogEntry[] = Object.entries(NOUS_GENERATED_PRICING)
    .filter(([slug]) => !curatedIds.has(slug))
    .map(([slug, row]) => ({
      slug,
      aliases: [],
      provider: 'nous',
      route: 'nous' as const,
      inputPerMTok: row.inputCostPerMTok,
      outputPerMTok: row.outputCostPerMTok,
      cacheReadPerMTok: row.cacheReadCostPerMTok ?? null,
      context: row.contextWindow,
      tier: row.tier,
      tools: row.capabilities.includes('tools'),
      reasoning: row.capabilities.includes('reasoning'),
      source_url: row.source_url,
      checked_at: row.checked_at,
      price_version: CATALOG_PRICE_VERSION,
      zdr_status: nousZdr.status,
      zdr_source_url: nousZdr.sourceUrl,
      pinOnly: false,
      uncensored: false,
      hardwareFit: 'cloud-only' as const,
      localAvailable: false,
    }))

  const curatedRows: CatalogEntry[] = SOURCED_CLOUD_MODELS.map((row) => {
    const defZdr = defaultZdrForRoute(row.route, row.id)
    return {
      slug: row.id,
      aliases: [...row.aliases],
      provider: row.route,
      route: row.route,
      inputPerMTok: row.inputCostPerMTok,
      outputPerMTok: row.outputCostPerMTok,
      cacheReadPerMTok: row.cacheReadCostPerMTok,
      ...(row.vendorListInputPerMTok !== undefined
        ? { vendorListInputPerMTok: row.vendorListInputPerMTok }
        : {}),
      ...(row.vendorListOutputPerMTok !== undefined
        ? { vendorListOutputPerMTok: row.vendorListOutputPerMTok }
        : {}),
      context: row.contextWindow,
      tier: row.tier,
      tools: row.tools,
      reasoning: row.reasoning,
      source_url: row.source_url,
      checked_at: row.checked_at,
      price_version: row.price_version ?? CATALOG_PRICE_VERSION,
      zdr_status: row.zdr_status ?? defZdr.status,
      zdr_source_url: row.zdr_source_url ?? defZdr.sourceUrl,
      pinOnly: Boolean(row.pinOnly),
      uncensored: Boolean(row.uncensored),
      hardwareFit: 'cloud-only' as const,
      localAvailable: false,
    }
  })

  return [...curatedRows, ...nousRows]
}

export const CATALOG: CatalogEntry[] = [...localEntries(), ...cloudEntries()]
