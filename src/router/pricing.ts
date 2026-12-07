import type { ModelMetadata, ModelTier } from './candidates.js'
import type { UsageInfo } from '../types.js'
import { buildDefaultPricing } from '../catalog/models.js'

/**
 * Default pricing/capability table keyed by canonical model id, built directly
 * from the single sourced catalog (`src/catalog/models.ts`) merged over the
 * generated Nous Portal snapshot (`src/catalog/nous.generated.ts`). Prices are
 * USD per 1M tokens and are NEVER hand-typed here.
 */
export const DEFAULT_PRICING: Record<string, Omit<ModelMetadata, 'model'>> = buildDefaultPricing()

/** Sentinel tier for a model we have no metadata for. */
const UNKNOWN_TIER: ModelTier = 'standard'

/**
 * Resolve metadata for a model. Resolution order, highest priority first:
 *   1. `explicit`   — a per-candidate `ModelMetadata` entry (authoritative)
 *   2. `overrides`  — `Router`'s `pricingOverrides[model]`
 *   3. `DEFAULT_PRICING[model]`
 *   4. unknown      — `Infinity` cost so cost-optimized only picks it when it
 *                     is the sole capable option (a warning is emitted then).
 */
export function resolveModelMetadata(
  model: string,
  explicit: ModelMetadata | undefined,
  overrides: Record<string, Partial<ModelMetadata>> | undefined,
): { meta: ModelMetadata; priced: boolean } {
  if (explicit) return { meta: explicit, priced: true }

  const base = DEFAULT_PRICING[model]
  const override = overrides?.[model]

  if (base || override) {
    const cacheReadCostPerMTok = override?.cacheReadCostPerMTok ?? base?.cacheReadCostPerMTok
    const cacheWriteCostPerMTok = override?.cacheWriteCostPerMTok ?? base?.cacheWriteCostPerMTok
    const sourceUrl = override?.sourceUrl ?? override?.source_url ?? base?.sourceUrl ?? base?.source_url
    const checkedAt = override?.checkedAt ?? override?.checked_at ?? base?.checkedAt ?? base?.checked_at
    return {
      meta: {
        model,
        inputCostPerMTok:
          override?.inputCostPerMTok ?? base?.inputCostPerMTok ?? Infinity,
        outputCostPerMTok:
          override?.outputCostPerMTok ?? base?.outputCostPerMTok ?? Infinity,
        ...(cacheReadCostPerMTok !== undefined ? { cacheReadCostPerMTok } : {}),
        ...(cacheWriteCostPerMTok !== undefined ? { cacheWriteCostPerMTok } : {}),
        contextWindow:
          override?.contextWindow ?? base?.contextWindow ?? Infinity,
        tier: override?.tier ?? base?.tier ?? UNKNOWN_TIER,
        capabilities: override?.capabilities ?? base?.capabilities ?? [],
        ...(sourceUrl !== undefined ? { sourceUrl } : {}),
        ...(checkedAt !== undefined ? { checkedAt } : {}),
      },
      priced: true,
    }
  }

  return {
    meta: {
      model,
      inputCostPerMTok: Infinity,
      outputCostPerMTok: Infinity,
      contextWindow: Infinity,
      tier: UNKNOWN_TIER,
      capabilities: [],
    },
    priced: false,
  }
}

/**
 * Actual USD cost from real token usage and resolved model pricing, crediting
 * provider-native prompt caching: `inputTokens` is the full-rate (uncached)
 * prompt, `cacheReadTokens` bills at the discounted cache-read rate, and
 * `cacheWriteTokens` at the cache-write rate. (Providers normalize usage so
 * these three are disjoint — see the provider `parse*Usage` helpers.) Returns
 * `undefined` when the model is unpriced (Infinity) or usage is unavailable, so
 * callers can distinguish "free/unknown" from "$0".
 */
export function computeActualCostUsd(
  meta: ModelMetadata | undefined,
  usage: UsageInfo | undefined,
): number | undefined {
  if (!meta || !usage) return undefined
  if (!isFinite(meta.inputCostPerMTok) || !isFinite(meta.outputCostPerMTok)) {
    return undefined
  }
  const cacheReadRate = meta.cacheReadCostPerMTok ?? meta.inputCostPerMTok * 0.1
  const cacheWriteRate = meta.cacheWriteCostPerMTok ?? meta.inputCostPerMTok * 1.25
  return (
    (usage.inputTokens / 1_000_000) * meta.inputCostPerMTok +
    ((usage.cacheReadTokens ?? 0) / 1_000_000) * cacheReadRate +
    ((usage.cacheWriteTokens ?? 0) / 1_000_000) * cacheWriteRate +
    (usage.outputTokens / 1_000_000) * meta.outputCostPerMTok
  )
}

/**
 * Baseline USD cost: what the *same request* would cost called **direct** on
 * `meta` (the reference model the caller would otherwise have used), with **no
 * caching** — i.e. every prompt token (uncached + cache-read + cache-write)
 * billed at the full input rate. Compared against {@link computeActualCostUsd}
 * on the routed model, `baseline − actual` is the honest, mechanism-based
 * savings (routing to a cheaper model + prompt caching). `undefined` when the
 * reference model is unpriced or usage is unavailable.
 */
export function computeBaselineCostUsd(
  meta: ModelMetadata | undefined,
  usage: UsageInfo | undefined,
): number | undefined {
  if (!meta || !usage) return undefined
  if (!isFinite(meta.inputCostPerMTok) || !isFinite(meta.outputCostPerMTok)) {
    return undefined
  }
  const totalPromptTokens =
    usage.inputTokens + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0)
  return (
    (totalPromptTokens / 1_000_000) * meta.inputCostPerMTok +
    (usage.outputTokens / 1_000_000) * meta.outputCostPerMTok
  )
}
