import type { LLMChatParams, RoutingHints } from '../types.js'
import { type ModelMetadata, TIER_RANK } from './candidates.js'
import { estimateInputTokens } from './estimate.js'

/**
 * Decide whether a model can serve a request. All checks are AND'd, and each
 * is skipped when its corresponding hint is absent — so with no hints (and no
 * tools) every model is considered capable. The only implicit requirement is
 * tool support when the request actually carries tools.
 */
export function isCapable(
  meta: ModelMetadata,
  hints: RoutingHints | undefined,
  params: LLMChatParams,
): boolean {
  // Pin-only checkpoints NEVER enter
  // `model: "auto"` or unpinned strategy selection under any circumstance; they
  // are only eligible when explicitly pinned via `hints.pin`.
  if (meta.pinOnly && !hints?.pin) return false

  const caps = meta.capabilities

  // Tools: required explicitly or implied by a tool-bearing request.
  if ((hints?.requireTools || params.tools.length > 0) && !caps.includes('tools')) {
    return false
  }

  if (caps.includes('text-only') && params.messages.some(m => m.images?.length)) return false
  if (hints?.requireVision && !caps.includes('vision')) return false

  if (hints?.minContextWindow && meta.contextWindow < hints.minContextWindow) {
    return false
  }

  if (hints?.tier && TIER_RANK[meta.tier] < TIER_RANK[hints.tier]) return false

  if (
    hints?.maxCostPerMTokOut !== undefined &&
    meta.outputCostPerMTok > hints.maxCostPerMTokOut
  ) {
    return false
  }

  if (hints?.tags && !hints.tags.every((t) => caps.includes(t))) return false

  // Context-window fit guard: estimated prompt + requested output must fit.
  const outputBudget = params.maxTokens ?? 4096
  if (estimateInputTokens(params) + outputBudget > meta.contextWindow) {
    return false
  }

  return true
}

export type ModelFamily =
  | 'claude'
  | 'openai'
  | 'deepseek'
  | 'qwen'
  | 'kimi'
  | 'hermes'
  | 'llama'
  | 'gemini'
  | 'mistral'
  | 'minimax'
  | 'subquadratic'
  | 'venice'
  | 'glm'
  | 'gemma'
  | 'other'

/**
 * Normalizes a provider/wire model ID (e.g. `anthropic/claude-sonnet-5`,
 * `openai-main/gpt-5`, `nousresearch/hermes-4-405b`) to its canonical model family.
 */
export function inferModelFamily(modelId: string | undefined | null): ModelFamily {
  const id = (modelId ?? '').trim().toLowerCase()
  if (!id) return 'other'
  if (id.startsWith('subq-') || id.startsWith('subquadratic/')) return 'subquadratic'
  if (id.startsWith('venice-uncensored')) return 'venice'
  if (id.includes('glm-')) return 'glm'
  if (id.includes('gemma-')) return 'gemma'
  if (id.includes('claude') || id.startsWith('anthropic/')) return 'claude'
  if (
    id.includes('gpt-') ||
    id.startsWith('openai/') ||
    id.startsWith('openai-main/') ||
    /(?:^|\/)o[134](?:$|-)/.test(id)
  ) {
    return 'openai'
  }
  if (id.includes('deepseek')) return 'deepseek'
  if (id.includes('qwen')) return 'qwen'
  if (id.includes('kimi') || id.includes('moonshot')) return 'kimi'
  if (id.includes('hermes')) return 'hermes'
  if (id.includes('llama')) return 'llama'
  if (id.includes('gemini') || id.startsWith('google/')) return 'gemini'
  if (id.includes('mistral') || id.includes('mixtral') || id.includes('codestral')) return 'mistral'
  if (id.includes('minimax')) return 'minimax'
  return 'other'
}
