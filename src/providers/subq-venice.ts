import { catalogModelsForRoute } from '../catalog/models.js'
import type { ProviderCandidate } from '../router/candidates.js'
import { OpenAIProvider } from './openai.js'

/** Both upstreams accept OpenAI chat completions. Never inherit OpenAI credentials. */
export function additionalChatCandidates(
  env: NodeJS.ProcessEnv = process.env,
  fetch?: typeof globalThis.fetch,
): ProviderCandidate[] {
  const candidates: ProviderCandidate[] = []
  for (const [id, key, baseURL] of [
    ['venice', env.VENICE_API_KEY, 'https://api.venice.ai/api/v1'],
    ['subquadratic', env.SUBQ_API_KEY, 'https://api.subq.ai/v1'],
  ] as const) {
    const apiKey = key?.trim()
    if (!apiKey) continue
    const models = catalogModelsForRoute(id).filter(m =>
      m.model !== 'subq-savant-1.5' || env.SUBQ_ENABLE_SAVANT_15 === 'true')
    const defaultModel = models.find(m => !m.pinOnly)!.model
    candidates.push({
      id, models,
      provider: new OpenAIProvider({ apiKey, baseURL, defaultModel, fetch }),
    })
  }
  return candidates
}
